import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  requireActiveWritableWorkspace,
  requireWorkspaceMember,
  resolveActorClasses,
  type AppAuth,
} from "@repo/auth";
import { userActor } from "@repo/domain";
import {
  and,
  asc,
  auditLogs,
  comments,
  createRepository,
  deliverables,
  desc,
  eq,
  generateId,
  guestIdentities,
  inArray,
  isNull,
  shareLinks,
  versions,
  videoAnnotations,
  workspaces,
  type Database,
  type ScopedRepository,
} from "@repo/db";
import { findShareLinkByTokenHash } from "@repo/db/lookups";
import {
  canManageProjectsAndWorkflow,
  createShareLinkSchema,
  createVideoCommentSchema,
  guestSessionSchema,
  isWorkspaceWritable,
  revokeShareLinkSchema,
} from "@repo/shared";
import {
  buildPreviewPrefix,
  getQuantizedPresignTtl,
  type StorageClient,
} from "@repo/storage";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { assertInWorkspace } from "../lib/assert-in-workspace.js";
import { createComment } from "../commands/comments.js";
import { enterShareLink } from "../commands/guests.js";
import { shareLinks as shareLinkCommands } from "../commands/index.js";
import { ApiHttpError } from "../lib/errors.js";
import { shareScopeWire, toCommentWire, toVersionWire } from "../lib/media-wire.js";
import {
  getClientIp,
  getUserAgent,
  requireAuthenticatedActor,
  resolveVerifiedTenantContext,
} from "../middleware/auth-tenant.js";
import {
  rewriteMasterPlaylist,
  rewriteVariantPlaylist,
} from "../services/hls-rewriter.js";

export interface ShareLinkRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  storage?: StorageClient;
  cookieSecret: string;
}

const GUEST_COOKIE_NAME = "codec_guest_review";

interface GuestSessionClaims {
  shareLinkId: string;
  guestId: string;
  name: string;
  email: string;
  exp: number;
}

export function hashShareToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

function hashPasscode(passcode: string, salt: string): string {
  return createHash("sha256").update(`${salt}:${passcode}`).digest("hex");
}

function signGuestClaims(claims: GuestSessionClaims, secret: string): string {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const sig = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

function verifyGuestClaims(
  cookieHeader: string | undefined,
  shareLinkId: string,
  secret: string,
): GuestSessionClaims | null {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(";").map((p) => p.trim());
  const match = pairs.find((p) => p.startsWith(`${GUEST_COOKIE_NAME}=`));
  if (!match) return null;

  const raw = decodeURIComponent(match.slice(GUEST_COOKIE_NAME.length + 1));
  const dotIdx = raw.indexOf(".");
  if (dotIdx <= 0) return null;

  const payload = raw.slice(0, dotIdx);
  const sig = raw.slice(dotIdx + 1);
  const expectedSig = createHmac("sha256", secret)
    .update(payload)
    .digest("base64url");

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (
    sigBuf.length !== expectedBuf.length ||
    !timingSafeEqual(sigBuf, expectedBuf)
  ) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf-8"),
    ) as GuestSessionClaims;
    if (
      parsed.shareLinkId !== shareLinkId ||
      typeof parsed.guestId !== "string" ||
      typeof parsed.exp !== "number" ||
      parsed.exp < Date.now()
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function createShareLinkRoutes(
  deps: ShareLinkRoutesDeps,
): FastifyPluginAsyncZod {
  const repository = createRepository(deps.db);

  async function resolveActiveShareLink(rawToken: string) {
    const tokenHash = hashShareToken(rawToken);
    const found = await findShareLinkByTokenHash(deps.db, tokenHash);
    const repo = found
      ? repository.systemScope(found.workspaceId, "guest share link")
      : null;
    const [link] = repo
      ? await repo.select().from(shareLinks).where(eq(shareLinks.id, found!.id)).limit(1)
      : [];

    if (!repo || !link || link.status === "revoked" || link.revokedAt !== null) {
      throw new ApiHttpError(
        404,
        "SHARE_LINK_NOT_FOUND",
        "Share link is invalid or has been revoked.",
      );
    }
    if (link.expiresAt && link.expiresAt.getTime() < Date.now()) {
      throw new ApiHttpError(
        410,
        "SHARE_LINK_EXPIRED",
        "This share link has expired.",
      );
    }

    const [workspace] = await repo
      .select({
        id: workspaces.id,
        name: workspaces.name,
        slug: workspaces.slug,
        status: workspaces.status,
      })
      .from(workspaces)
      .where(eq(workspaces.id, link.workspaceId))
      .limit(1);

    if (!workspace || workspace.status === "suspended") {
      throw new ApiHttpError(
        403,
        "WORKSPACE_SUSPENDED",
        "Workspace is unavailable.",
      );
    }

    return { link, workspace, repo };
  }

  /** What a link opens: its scope, limited to versions shared with the client. */
  async function resolveShareAssetsAndVersions(
    repo: ScopedRepository,
    link: typeof shareLinks.$inferSelect,
  ) {
    // `share_links_scope_check` guarantees the columns each scope type needs.
    const scope =
      link.scopeType === "deliverable"
        ? [eq(deliverables.id, link.deliverableId!)]
        : [
            eq(deliverables.projectId, link.projectId!),
            ...(link.scopeType === "folder"
              ? [eq(deliverables.folderName, link.folderName!)]
              : []),
          ];

    const inScope = await repo
      .select()
      .from(deliverables)
      .where(
        and(
          eq(deliverables.workspaceId, link.workspaceId),
          isNull(deliverables.deletedAt),
          ...scope,
        ),
      )
      .orderBy(desc(deliverables.updatedAt));

    const shared =
      inScope.length > 0
        ? await repo
            .select()
            .from(versions)
            .where(
              and(
                eq(versions.workspaceId, link.workspaceId),
                inArray(versions.deliverableId, inScope.map((d) => d.id)),
                eq(versions.isClientVisible, true),
                isNull(versions.deletedAt),
              ),
            )
            .orderBy(desc(versions.versionNumber))
        : [];

    const visible = new Set(shared.map((v) => v.deliverableId));
    return { assets: inScope.filter((d) => visible.has(d.id)), versions: shared };
  }

  function requireGuestSession(
    request: FastifyRequest,
    shareLinkId: string,
  ): GuestSessionClaims {
    const claims = verifyGuestClaims(
      request.headers.cookie,
      shareLinkId,
      deps.cookieSecret,
    );
    if (!claims) {
      throw new ApiHttpError(
        401,
        "GUEST_SESSION_REQUIRED",
        "Enter your name and email to review or comment on this share link.",
      );
    }
    return claims;
  }

  return async (app) => {
    // Share entry is limited per IP (route config) and per link, so rotating
    // addresses cannot guess a passcode or flood one link.
    const linkEntryLimit = app.createRateLimit({
      max: 30,
      timeWindow: 60_000,
      keyGenerator: (request) => `share-entry:${(request.params as { token: string }).token}`,
    });

    app.get(
      "/api/v1/workspace/share-links",
      {
        schema: {
          querystring: z.object({ projectId: z.string().optional() }),
        },
      },
      async (request) => {
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireWorkspaceMember(ctx);

        if (!canManageProjectsAndWorkflow(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(403, "FORBIDDEN", "Permission denied.");
        }

        const conditions = [eq(shareLinks.workspaceId, ctx.workspaceId)];
        if (request.query.projectId) {
          conditions.push(eq(shareLinks.projectId, request.query.projectId));
        }

        const links = await repo
          .select()
          .from(shareLinks)
          .where(and(...conditions))
          .orderBy(desc(shareLinks.createdAt));

        return {
          shareLinks: links.map((l) => ({
            id: l.id,
            scope: shareScopeWire(l.scopeType),
            mode: l.mode,
            assetId: l.deliverableId,
            projectId: l.projectId,
            folderName: l.folderName,
            hasPasscode: Boolean(l.passcodeHash),
            expiresAt: l.expiresAt,
            canComment: l.canComment,
            canApprove: l.canApprove,
            canDownload: l.canDownload,
            revokedAt: l.revokedAt,
            rowVersion: l.rowVersion,
            createdAt: l.createdAt,
          })),
        };
      },
    );

    app.post(
      "/api/v1/workspace/share-links",
      {
        schema: {
          body: createShareLinkSchema,
        },
      },
      async (request, reply) => {
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx);

        if (!canManageProjectsAndWorkflow(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "Only agency owners or project managers can create share links.",
          );
        }

        const body = request.body;
        const rawToken = randomBytes(24).toString("base64url");
        const tokenHash = hashShareToken(rawToken);
        const id = generateId();
        const passcodeHash = body.passcode
          ? hashPasscode(body.passcode, id)
          : null;

        await assertInWorkspace(repo, "asset", body.assetId);
        await assertInWorkspace(repo, "project", body.projectId);

        // A folder link without a folder name is a link to the whole project.
        const scopeType =
          body.scope === "video" ? "deliverable" : body.folderName ? "folder" : "project";
        let projectId = body.projectId ?? null;
        if (scopeType === "deliverable") {
          if (!body.assetId) {
            throw new ApiHttpError(400, "SHARE_SCOPE_INCOMPLETE", "Choose the video to share.");
          }
          const [deliverable] = await repo
            .select({ projectId: deliverables.projectId })
            .from(deliverables)
            .where(eq(deliverables.id, body.assetId))
            .limit(1);
          projectId = deliverable!.projectId;
        } else if (!projectId) {
          throw new ApiHttpError(400, "SHARE_SCOPE_INCOMPLETE", "Choose the project to share.");
        }

        const [created] = await repo
          .insert(shareLinks)
          .values({
            id,
            workspaceId: ctx.workspaceId,
            tokenHash,
            scopeType,
            mode: body.mode,
            deliverableId: scopeType === "deliverable" ? body.assetId! : null,
            projectId,
            folderName: scopeType === "folder" ? body.folderName! : null,
            passcodeHash,
            expiresAt: body.expiresAt ? new Date(body.expiresAt) : null,
            canComment: body.canComment,
            canApprove: body.canApprove,
            canDownload: body.canDownload,
            createdById: actor.userId,
          })
          .returning();

        await repo.insert(auditLogs).values({
          id: generateId(),
          workspaceId: ctx.workspaceId,
          actorUserId: actor.userId,
          action: "share_link.created",
          targetType: "share_link",
          targetId: id,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: {
            scope: body.scope,
            mode: body.mode,
            assetId: body.assetId ?? null,
          },
        });

        return reply.status(201).send({
          shareLink: {
            id: created!.id,
            scope: shareScopeWire(created!.scopeType),
            mode: created!.mode,
            canComment: created!.canComment,
            canApprove: created!.canApprove,
            canDownload: created!.canDownload,
            expiresAt: created!.expiresAt,
            rowVersion: created!.rowVersion,
          },
          token: rawToken,
        });
      },
    );

    app.delete(
      "/api/v1/workspace/share-links/:shareLinkId",
      {
        schema: {
          params: z.object({ shareLinkId: z.string().min(1) }),
          body: revokeShareLinkSchema,
        },
      },
      async (request) => {
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        // Revoke is on the §5.7 read-only allowlist: the command checks the
        // workspace status against the share-link machine, not this route.
        requireWorkspaceMember(ctx);

        if (!canManageProjectsAndWorkflow(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(403, "FORBIDDEN", "Permission denied.");
        }

        const shareLink = await shareLinkCommands.revoke(repo, {
          shareLinkId: request.params.shareLinkId,
          expectedRowVersion: request.body.expectedRowVersion,
          actor: userActor(actor.userId, resolveActorClasses(ctx)),
          workspaceStatus: ctx.workspaceStatus,
          audit: {
            actorUserId: actor.userId,
            ipAddress: getClientIp(request),
            userAgent: getUserAgent(request),
          },
        });

        return { revoked: true, shareLinkId: shareLink.id, shareLink };
      },
    );

    app.get(
      "/api/v1/share/:token",
      {
        schema: {
          params: z.object({ token: z.string().min(1) }),
        },
      },
      async (request) => {
        const { link, workspace, repo } = await resolveActiveShareLink(
          request.params.token,
        );
        const guest = verifyGuestClaims(
          request.headers.cookie,
          link.id,
          deps.cookieSecret,
        );

        if (link.passcodeHash && !guest) {
          return {
            requiresPasscode: true,
            requiresGuestEntry: true,
            workspaceName: workspace.name,
            scope: shareScopeWire(link.scopeType),
            mode: link.mode,
            assets: [],
          };
        }

        const { assets, versions: shared } = await resolveShareAssetsAndVersions(repo, link);
        const versionIds = shared.map((v) => v.id);
        const versionById = new Map(shared.map((v) => [v.id, v]));

        const commentRows =
          versionIds.length > 0
            ? await repo
                .select()
                .from(comments)
                .where(
                  and(
                    eq(comments.workspaceId, link.workspaceId),
                    inArray(comments.versionId, versionIds),
                    eq(comments.audience, "client"),
                    isNull(comments.deletedAt),
                  ),
                )
                .orderBy(asc(comments.frame), asc(comments.createdAt))
            : [];

        const guestIds = commentRows.flatMap((c) => c.guestIdentityId ?? []);
        const guests =
          guestIds.length > 0
            ? await repo
                .select({ id: guestIdentities.id, name: guestIdentities.displayName })
                .from(guestIdentities)
                .where(inArray(guestIdentities.id, guestIds))
            : [];
        const guestNames = new Map(guests.map((g) => [g.id, g.name]));

        // A drawing goes only with a comment the guest can read (Invariant 13).
        const visibleCommentIds = new Set(commentRows.map((c) => c.id));
        const annotations =
          versionIds.length > 0
            ? (
                await repo
                  .select()
                  .from(videoAnnotations)
                  .where(
                    and(
                      eq(videoAnnotations.workspaceId, link.workspaceId),
                      inArray(videoAnnotations.versionId, versionIds),
                    ),
                  )
              ).filter((a) => !a.commentId || visibleCommentIds.has(a.commentId))
            : [];

        return {
          requiresPasscode: false,
          requiresGuestEntry: !guest,
          guest: guest ? { name: guest.name, email: guest.email } : null,
          workspaceName: workspace.name,
          scope: shareScopeWire(link.scopeType),
          mode: link.mode,
          canComment: link.mode === "review" && link.canComment,
          canApprove: link.mode === "review" && link.canApprove,
          canDownload: link.canDownload,
          assets: assets.map((asset) => ({
            id: asset.id,
            title: asset.name,
            folderName: asset.folderName,
            versions: shared
              .filter((v) => v.deliverableId === asset.id)
              .map((v) => {
                const wire = toVersionWire(v);
                return {
                  id: wire.id,
                  versionNumber: wire.versionNumber,
                  durationMs: wire.durationMs,
                  fps: wire.fps,
                  width: wire.width,
                  height: wire.height,
                  transcodeStatus: wire.transcodeStatus,
                };
              }),
          })),
          comments: commentRows.map((c) => {
            const guestName = c.guestIdentityId ? (guestNames.get(c.guestIdentityId) ?? null) : null;
            return {
              ...toCommentWire(c, versionById.get(c.versionId)!, guestName),
              authorDisplayName: guestName ?? "Studio Team",
            };
          }),
          annotations,
          // Review is being rebuilt; the field stays so the screen keeps its shape.
          approvals: [],
        };
      },
    );

    app.post(
      "/api/v1/share/:token/guest",
      {
        schema: {
          params: z.object({ token: z.string().min(1) }),
          body: guestSessionSchema,
        },
        config: { rateLimit: { max: 10, timeWindow: 60_000 } },
      },
      async (request, reply) => {
        const { link, repo } = await resolveActiveShareLink(request.params.token);

        const limit = await linkEntryLimit(request);
        if (!limit.isAllowed && limit.isExceeded) {
          throw new ApiHttpError(429, "RATE_LIMITED", "Too many attempts. Try again in a minute.", {
            "Retry-After": String(limit.ttlInSeconds),
          });
        }

        if (link.passcodeHash) {
          const provided = request.body.passcode ?? "";
          if (hashPasscode(provided, link.id) !== link.passcodeHash) {
            throw new ApiHttpError(
              403,
              "INVALID_PASSCODE",
              "Invalid share link passcode.",
            );
          }
        }

        const identity = await enterShareLink(repo, {
          shareLinkId: link.id,
          email: request.body.email,
          name: request.body.name,
        });

        const claims: GuestSessionClaims = {
          shareLinkId: link.id,
          guestId: identity.id,
          name: request.body.name,
          email: request.body.email,
          exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
        };
        const tokenValue = signGuestClaims(claims, deps.cookieSecret);
        const isProd = deps.domainConfig.nodeEnv === "production";

        reply.header(
          "Set-Cookie",
          `${GUEST_COOKIE_NAME}=${encodeURIComponent(tokenValue)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 24 * 60 * 60}${isProd ? "; Secure" : ""}`,
        );

        return {
          authenticated: true,
          guest: { name: claims.name, email: claims.email },
        };
      },
    );

    app.get(
      "/api/v1/share/:token/hls/:versionId/master.m3u8",
      {
        schema: {
          params: z.object({
            token: z.string().min(1),
            versionId: z.string().min(1),
          }),
        },
      },
      async (request, reply) => {
        const { link, repo } = await resolveActiveShareLink(request.params.token);
        if (link.passcodeHash) {
          requireGuestSession(request, link.id);
        }
        if (!deps.storage) {
          throw new ApiHttpError(503, "STORAGE_UNAVAILABLE", "Storage not configured.");
        }

        const { versions: shared } = await resolveShareAssetsAndVersions(repo, link);
        const version = shared.find((v) => v.id === request.params.versionId);
        if (!version || !version.hlsMasterKey) {
          throw new ApiHttpError(404, "HLS_NOT_READY", "HLS preview not available.");
        }

        const rawMaster = await deps.storage.getObjectText(version.hlsMasterKey);
        const rewritten = rewriteMasterPlaylist(
          rawMaster,
          (variantPath) =>
            `/api/v1/share/${encodeURIComponent(request.params.token)}/hls/${encodeURIComponent(version.id)}/${variantPath}`,
        );

        return reply
          .header("Content-Type", "application/vnd.apple.mpegurl")
          .send(rewritten);
      },
    );

    app.get(
      "/api/v1/share/:token/hls/:versionId/:variantName",
      {
        schema: {
          params: z.object({
            token: z.string().min(1),
            versionId: z.string().min(1),
            variantName: z.string().regex(/^[a-zA-Z0-9._-]+\.m3u8$/),
          }),
        },
      },
      async (request, reply) => {
        const { link, repo } = await resolveActiveShareLink(request.params.token);
        if (link.passcodeHash) {
          requireGuestSession(request, link.id);
        }
        const storage = deps.storage;
        if (!storage) {
          throw new ApiHttpError(503, "STORAGE_UNAVAILABLE", "Storage not configured.");
        }

        const { versions: shared } = await resolveShareAssetsAndVersions(repo, link);
        const version = shared.find((v) => v.id === request.params.versionId);
        if (!version) {
          throw new ApiHttpError(404, "VIDEO_NOT_FOUND", "Video not found.");
        }

        const prefix = buildPreviewPrefix(
          link.workspaceId,
          version.deliverableId,
          version.versionNumber,
        );
        const rawVariant = await storage.getObjectText(
          `${prefix}/${request.params.variantName}`,
        );
        const ttl = getQuantizedPresignTtl();
        const rewritten = await rewriteVariantPlaylist(rawVariant, (relPath) =>
          storage.presignGetObject(`${prefix}/${relPath}`, ttl),
        );

        return reply
          .header("Content-Type", "application/vnd.apple.mpegurl")
          .send(rewritten);
      },
    );

    app.post(
      "/api/v1/share/:token/versions/:versionId/comments",
      {
        schema: {
          params: z.object({
            token: z.string().min(1),
            versionId: z.string().min(1),
          }),
          body: createVideoCommentSchema,
        },
      },
      async (request, reply) => {
        const { link, workspace, repo } = await resolveActiveShareLink(
          request.params.token,
        );
        if (!isWorkspaceWritable(workspace.status)) {
          throw new ApiHttpError(403, "WORKSPACE_READ_ONLY", "Workspace is read-only.");
        }
        if (!link.canComment) {
          throw new ApiHttpError(403, "FORBIDDEN", "Comments are disabled on this link.");
        }

        const guest = requireGuestSession(request, link.id);
        const { versions: shared } = await resolveShareAssetsAndVersions(repo, link);
        const version = shared.find((v) => v.id === request.params.versionId);
        if (!version) {
          throw new ApiHttpError(404, "VIDEO_NOT_FOUND", "Video version not found.");
        }

        const { comment, annotation, guestName } = await createComment(repo, {
          version,
          author: { kind: "guest", shareLinkId: link.id, email: guest.email, name: guest.name },
          body: request.body.body,
          timestampMs: request.body.timestampMs,
          frameNumber: request.body.frameNumber,
          parentId: request.body.parentId,
          annotation: request.body.annotation,
        });

        return reply
          .status(201)
          .send({ comment: toCommentWire(comment, version, guestName), annotation });
      },
    );

    // Decisions come back with review requests (§4.3, F5).
    app.post("/api/v1/share/:token/versions/:versionId/review", async () => {
      throw new ApiHttpError(
        410,
        "REVIEW_REBUILDING",
        "Review is being rebuilt, so approvals are not available yet.",
      );
    });

    app.get(
      "/api/v1/share/:token/versions/:versionId/download",
      {
        schema: {
          params: z.object({
            token: z.string().min(1),
            versionId: z.string().min(1),
          }),
        },
      },
      async (request) => {
        const { link, repo } = await resolveActiveShareLink(request.params.token);
        if (link.passcodeHash) {
          requireGuestSession(request, link.id);
        }
        if (!link.canDownload) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "Downloads are disabled on this share link.",
          );
        }
        if (!deps.storage) {
          throw new ApiHttpError(
            503,
            "STORAGE_UNAVAILABLE",
            "Object storage is not configured.",
          );
        }

        const { assets, versions: shared } = await resolveShareAssetsAndVersions(repo, link);
        const version = shared.find((v) => v.id === request.params.versionId);
        const asset = version
          ? assets.find((a) => a.id === version.deliverableId)
          : undefined;
        if (!version || !asset) {
          throw new ApiHttpError(404, "VIDEO_NOT_FOUND", "Video not found.");
        }

        const safeFileName = `${asset.name.replace(/[^a-zA-Z0-9._-]+/g, "-")}-v${version.versionNumber}.mp4`;
        const downloadUrl = await deps.storage.presignGetObject(
          version.originalKey,
          900,
          safeFileName,
        );
        return { downloadUrl };
      },
    );
  };
}
