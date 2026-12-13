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
  desc,
  eq,
  generateId,
  inArray,
  isNull,
  shareLinks,
  videoAnnotations,
  videoApprovals,
  videoAssets,
  videoComments,
  videoVersions,
  workspaces,
  type Database,
  createRepository,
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
  submitReviewDecisionSchema,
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
import { shareLinks as shareLinkCommands } from "../commands/index.js";
import { ApiHttpError } from "../lib/errors.js";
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

    if (!repo || !link || link.revokedAt !== null) {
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

  async function resolveShareAssetsAndVersions(
    repo: ScopedRepository,
    link: typeof shareLinks.$inferSelect,
  ) {
    const assetConditions = [
      eq(videoAssets.workspaceId, link.workspaceId),
      eq(videoAssets.isClientVisible, true),
      isNull(videoAssets.deletedAt),
    ];

    if (link.scope === "video" && link.assetId) {
      assetConditions.push(eq(videoAssets.id, link.assetId));
    } else if (link.scope === "folder" && link.projectId) {
      assetConditions.push(eq(videoAssets.projectId, link.projectId));
      if (link.folderName) {
        assetConditions.push(eq(videoAssets.folderName, link.folderName));
      }
    }

    const assets = await repo
      .select()
      .from(videoAssets)
      .where(and(...assetConditions))
      .orderBy(desc(videoAssets.updatedAt));

    const assetIds = assets.map((a) => a.id);
    const versions =
      assetIds.length > 0
        ? await repo
            .select()
            .from(videoVersions)
            .where(
              and(
                eq(videoVersions.workspaceId, link.workspaceId),
                inArray(videoVersions.assetId, assetIds),
                eq(videoVersions.isClientVisible, true),
                isNull(videoVersions.deletedAt),
              ),
            )
            .orderBy(desc(videoVersions.versionNumber))
        : [];

    return { assets, versions };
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
          .select({
            id: shareLinks.id,
            scope: shareLinks.scope,
            mode: shareLinks.mode,
            assetId: shareLinks.assetId,
            projectId: shareLinks.projectId,
            folderName: shareLinks.folderName,
            hasPasscode: shareLinks.passcodeHash,
            expiresAt: shareLinks.expiresAt,
            canComment: shareLinks.canComment,
            canApprove: shareLinks.canApprove,
            canDownload: shareLinks.canDownload,
            revokedAt: shareLinks.revokedAt,
            rowVersion: shareLinks.rowVersion,
            createdAt: shareLinks.createdAt,
          })
          .from(shareLinks)
          .where(and(...conditions))
          .orderBy(desc(shareLinks.createdAt));

        return {
          shareLinks: links.map((l) => ({
            ...l,
            hasPasscode: Boolean(l.hasPasscode),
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

        const [created] = await repo
          .insert(shareLinks)
          .values({
            id,
            workspaceId: ctx.workspaceId,
            tokenHash,
            scope: body.scope,
            mode: body.mode,
            assetId: body.assetId ?? null,
            projectId: body.projectId ?? null,
            folderName: body.folderName ?? null,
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
            scope: created!.scope,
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
            scope: link.scope,
            mode: link.mode,
            assets: [],
          };
        }

        const { assets, versions } = await resolveShareAssetsAndVersions(repo, link);
        const versionIds = versions.map((v) => v.id);

        const comments =
          versionIds.length > 0
            ? await repo
                .select({
                  id: videoComments.id,
                  versionId: videoComments.versionId,
                  parentId: videoComments.parentId,
                  guestName: videoComments.guestName,
                  authorUserId: videoComments.authorUserId,
                  timestampMs: videoComments.timestampMs,
                  frameNumber: videoComments.frameNumber,
                  body: videoComments.body,
                  createdAt: videoComments.createdAt,
                })
                .from(videoComments)
                .where(
                  and(
                    eq(videoComments.workspaceId, link.workspaceId),
                    inArray(videoComments.versionId, versionIds),
                    eq(videoComments.visibility, "client"),
                  ),
                )
                .orderBy(asc(videoComments.timestampMs))
            : [];

        const annotations =
          versionIds.length > 0
            ? await repo
                .select()
                .from(videoAnnotations)
                .where(
                  and(
                    eq(videoAnnotations.workspaceId, link.workspaceId),
                    inArray(videoAnnotations.versionId, versionIds),
                  ),
                )
            : [];

        const approvals =
          versionIds.length > 0
            ? await repo
                .select()
                .from(videoApprovals)
                .where(
                  and(
                    eq(videoApprovals.workspaceId, link.workspaceId),
                    inArray(videoApprovals.versionId, versionIds),
                  ),
                )
                .orderBy(desc(videoApprovals.createdAt))
            : [];

        return {
          requiresPasscode: false,
          requiresGuestEntry: !guest,
          guest: guest ? { name: guest.name, email: guest.email } : null,
          workspaceName: workspace.name,
          scope: link.scope,
          mode: link.mode,
          canComment: link.mode === "review" && link.canComment,
          canApprove: link.mode === "review" && link.canApprove,
          canDownload: link.canDownload,
          assets: assets.map((asset) => ({
            id: asset.id,
            title: asset.title,
            folderName: asset.folderName,
            versions: versions
              .filter((v) => v.assetId === asset.id)
              .map((v) => ({
                id: v.id,
                versionNumber: v.versionNumber,
                durationMs: v.durationMs,
                fps: v.fps,
                width: v.width,
                height: v.height,
                transcodeStatus: v.transcodeStatus,
              })),
          })),
          comments: comments.map((c) => ({
            ...c,
            authorDisplayName: c.guestName ?? "Studio Team",
          })),
          annotations,
          approvals,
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
      },
      async (request, reply) => {
        const { link } = await resolveActiveShareLink(request.params.token);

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

        const claims: GuestSessionClaims = {
          shareLinkId: link.id,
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

        const { versions } = await resolveShareAssetsAndVersions(repo, link);
        const version = versions.find((v) => v.id === request.params.versionId);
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

        const { versions } = await resolveShareAssetsAndVersions(repo, link);
        const version = versions.find((v) => v.id === request.params.versionId);
        if (!version) {
          throw new ApiHttpError(404, "VIDEO_NOT_FOUND", "Video not found.");
        }

        const prefix = buildPreviewPrefix(
          link.workspaceId,
          version.assetId,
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
        const { versions } = await resolveShareAssetsAndVersions(repo, link);
        const version = versions.find((v) => v.id === request.params.versionId);
        if (!version) {
          throw new ApiHttpError(404, "VIDEO_NOT_FOUND", "Video version not found.");
        }

        if (request.body.parentId) {
          const [parent] = await repo
            .select({ id: videoComments.id })
            .from(videoComments)
            .where(
              and(
                eq(videoComments.id, request.body.parentId),
                eq(videoComments.versionId, version.id),
                eq(videoComments.visibility, "client"),
              ),
            )
            .limit(1);
          if (!parent) {
            throw new ApiHttpError(404, "COMMENT_NOT_FOUND", "Parent comment not found.");
          }
        }

        const commentId = generateId();
        const [comment] = await repo
          .insert(videoComments)
          .values({
            id: commentId,
            workspaceId: link.workspaceId,
            versionId: version.id,
            parentId: request.body.parentId ?? null,
            guestName: guest.name,
            guestEmail: guest.email,
            timestampMs: request.body.timestampMs,
            frameNumber: request.body.frameNumber,
            body: request.body.body,
            visibility: "client",
          })
          .returning();

        let annotation = null;
        if (request.body.annotation) {
          const [ann] = await repo
            .insert(videoAnnotations)
            .values({
              id: generateId(),
              workspaceId: link.workspaceId,
              versionId: version.id,
              commentId,
              timestampMs: request.body.timestampMs,
              frameNumber: request.body.frameNumber,
              aspectRatio: request.body.annotation.aspectRatio,
              elements: request.body.annotation.elements,
            })
            .returning();
          annotation = ann ?? null;
        }

        return reply.status(201).send({ comment, annotation });
      },
    );

    app.post(
      "/api/v1/share/:token/versions/:versionId/review",
      {
        schema: {
          params: z.object({
            token: z.string().min(1),
            versionId: z.string().min(1),
          }),
          body: submitReviewDecisionSchema,
        },
      },
      async (request, reply) => {
        const { link, workspace, repo } = await resolveActiveShareLink(
          request.params.token,
        );
        if (!isWorkspaceWritable(workspace.status)) {
          throw new ApiHttpError(403, "WORKSPACE_READ_ONLY", "Workspace is read-only.");
        }
        if (!link.canApprove) {
          throw new ApiHttpError(403, "FORBIDDEN", "Approvals are disabled on this link.");
        }

        const guest = requireGuestSession(request, link.id);
        const { assets, versions } = await resolveShareAssetsAndVersions(repo, link);
        const version = versions.find((v) => v.id === request.params.versionId);
        const asset = version
          ? assets.find((a) => a.id === version.assetId)
          : undefined;
        if (!version || !asset) {
          throw new ApiHttpError(404, "VIDEO_NOT_FOUND", "Video version not found.");
        }

        const [approval] = await repo
          .insert(videoApprovals)
          .values({
            id: generateId(),
            workspaceId: link.workspaceId,
            versionId: version.id,
            projectId: asset.projectId,
            guestName: guest.name,
            guestEmail: guest.email,
            decision: request.body.decision,
            note: request.body.note ?? null,
          })
          .returning();

        return reply.status(201).send({ approval });
      },
    );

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

        const { assets, versions } = await resolveShareAssetsAndVersions(repo, link);
        const version = versions.find((v) => v.id === request.params.versionId);
        const asset = version
          ? assets.find((a) => a.id === version.assetId)
          : undefined;
        if (!version || !asset) {
          throw new ApiHttpError(404, "VIDEO_NOT_FOUND", "Video not found.");
        }

        const safeFileName = `${asset.title.replace(/[^a-zA-Z0-9._-]+/g, "-")}-v${version.versionNumber}.mp4`;
        const downloadUrl = await deps.storage.presignGetObject(
          version.originalObjectKey,
          900,
          safeFileName,
        );
        return { downloadUrl };
      },
    );
  };
}
