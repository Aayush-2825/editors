import type { AppAuth } from "@repo/auth";
import { actorUserId, authorize, domainActorFor, linkPermits, outsideCommentCondition, toPerm, type PolicyContext, type ResourceAction } from "@repo/authz";
import type { ShareTokens } from "@repo/commands";
import {
  and,
  auditLogs,
  comments,
  createRepository,
  asc,
  deliverables,
  desc,
  eq,
  generateId,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  not,
  or,
  shownToClients,
  keyset,
  latestShownScriptVersion,
  latestShownStoryboardVersion,
  scripts,
  scriptVersions,
  storyboardExports,
  storyboards,
  canvases,
  storyboardVersions,
  shareLinks,
  versions,
  workspaces,
  type Database,
  type ScopedRepository,
  linkTargetIsLive,
} from "@repo/db";
import { findShareLinkByTokenHash } from "@repo/db/lookups";
import {
  createShareLinkSchema,
  pageQuerySchema,
  createScriptVersionCommentSchema,
  createStoryboardCommentSchema,
  createStoryboardExportSchema,
  createVideoCommentSchema,
  decideReviewRequestSchema,
  guestCodeSchema,
  guestSessionSchema,
  isWorkspaceWritable,
  revokeShareLinkSchema,
  shareLinkListQuerySchema,
  updateShareLinkSchema,
  type WorkspaceStatus,
} from "@repo/shared";
import {
  getQuantizedPresignTtl,
  type StorageClient,
} from "@repo/storage";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { assertInWorkspace } from "../lib/assert-in-workspace.js";
import { createComment, refuseAnnotation } from "../commands/comments.js";
import { confirmGuestCode, requestGuestCode, type SendGuestCode } from "../commands/guest-codes.js";
import { enterShareLink, findGuestSession, invalidPasscode, type GuestSession } from "../commands/guests.js";
import { shareLinks as shareLinkCommands } from "../commands/index.js";
import { assertLinkOpen, hashShareToken, noteOpened } from "../commands/share-links.js";
import { reviews } from "../commands/reviews.js";
import { idempotently } from "../lib/idempotency.js";
import { versionGone } from "../commands/scripts.js";
import { storyboardCommands, storyboardVersionGone } from "../commands/storyboards.js";
import { currentPublication, readPublication } from "../lib/canvas-external.js";
import { outsideStoryboardComments, outsideStoryboardVersion, storyboardExportWire } from "../lib/outside-storyboards.js";
import { assertDecidable, authorizeDecisionAccess, externalStatus } from "./reviews.js";
import { requireDerivedFolder, requireOwnObjectKey } from "../lib/derived-keys.js";
import { auditDownloads, originalTtl } from "../lib/original-downloads.js";
import { ApiHttpError } from "../lib/errors.js";
import { externalMedia } from "../lib/external-media.js";
import { guestCookie, guestSessionRequired, readGuestToken } from "../lib/guest-cookie.js";
import { shareScopeWire } from "../lib/media-wire.js";
import { assertBlock, outsideDocument, outsideScriptComments, outsideScriptVersion } from "../lib/outside-scripts.js";
import { registryFacts, registryGuests } from "../lib/share-registry.js";
import { shareLinkUrl } from "../lib/share-url.js";
import { checkPasscode, hashPasscode } from "../lib/passcode.js";
import { getClientIp, getUserAgent } from "../middleware/auth-tenant.js";
import { assertAllowed, requireGuestAuthz, requireRequestAuthz, type RequestAuthz } from "../middleware/authz.js";
import {
  readManifest,
  rewriteMasterPlaylist,
  rewriteVariantPlaylist,
} from "../services/hls-rewriter.js";
import type { Redis } from "ioredis";

type ShareLinkRow = typeof shareLinks.$inferSelect;

export interface ShareLinkRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  storage?: StorageClient;
  sendGuestCode?: SendGuestCode;
  shareTokens: ShareTokens;
  redis?: Redis;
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

    assertLinkOpen(link);
    if (!repo || !link) throw new Error("an open share link has a row");
    // A link to something deleted says no more than one that never was; a restore brings it back.
    if (!(await showsSomethingLive(repo, link))) throw new ApiHttpError(404, "SHARE_LINK_NOT_FOUND", "Share link not found.");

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

  async function showsSomethingLive(repo: ScopedRepository, link: ShareLinkRow): Promise<boolean> {
    const [row] = await repo.select({ id: shareLinks.id }).from(shareLinks).where(and(eq(shareLinks.id, link.id), linkTargetIsLive())).limit(1);
    return row !== undefined;
  }

  /**
   * The one script of a script's link, at its newest version shown outside, with the notes to
   * whoever reads there. Null while nothing of it is shown.
   */
  async function sharedScript(authz: RequestAuthz, scriptId: string) {
    const { repo } = authz;
    const [latest] = await repo
      .select({ id: scriptVersions.id })
      .from(scriptVersions)
      .where(and(eq(scriptVersions.scriptId, scriptId), latestShownScriptVersion()))
      .limit(1);
    const version = latest ? await outsideScriptVersion(authz, latest.id) : null;
    if (!version) return null;
    const said = await repo
      .select({ id: comments.id })
      .from(comments)
      .where(and(eq(comments.scriptVersionId, version.id), eq(comments.audience, "client")))
      .orderBy(asc(comments.createdAt), asc(comments.id));
    return { version, comments: await outsideScriptComments(authz, said.map((row) => row.id), version.content) };
  }

  /** The one board of a board's link, the same way. */
  async function sharedStoryboard(authz: RequestAuthz, storyboardId: string) {
    const { repo } = authz;
    const [latest] = await repo
      .select({ id: storyboardVersions.id })
      .from(storyboardVersions)
      .where(and(eq(storyboardVersions.storyboardId, storyboardId), latestShownStoryboardVersion()))
      .limit(1);
    const version = latest ? await outsideStoryboardVersion(authz, latest.id, deps.storage) : null;
    if (!version) return null;
    const said = await repo
      .select({ id: comments.id })
      .from(comments)
      .where(and(eq(comments.storyboardVersionId, version.id), eq(comments.audience, "client")))
      .orderBy(asc(comments.createdAt), asc(comments.id));
    return { version, comments: await outsideStoryboardComments(authz, said.map((row) => row.id), version.frames) };
  }

  /** The publication a canvas link's canvas shows now, with the notes to whoever reads there. */
  async function sharedCanvas(authz: RequestAuthz, canvasId: string) {
    const { repo } = authz;
    const [canvas] = await repo.select({ projectId: canvases.projectId }).from(canvases).where(eq(canvases.id, canvasId));
    const publication = canvas && (await currentPublication(repo, canvas.projectId));
    if (!canvas || !publication) return null;
    const policy = await authz.load({ canvasPublicationIds: [publication.id] });
    if (!authorize(policy, { kind: "canvas_publication", id: publication.id }, "view").allow) return null;
    const { wire, counted } = await readPublication(repo, canvas.projectId, publication, deps.storage);
    const said = await repo
      .select({ id: comments.id, parentId: comments.parentId, plainText: comments.plainText, ordinal: comments.canvasOrdinal, createdAt: comments.createdAt })
      .from(comments)
      .where(
        and(
          eq(comments.canvasPublicationId, publication.id),
          eq(comments.audience, "client"),
          outsideCommentCondition(policy, { kind: "canvas_publication", id: publication.id }),
          isNull(comments.deletedAt),
        ),
      )
      .orderBy(asc(comments.createdAt), asc(comments.id));
    return { ...wire, comments: said.map((note) => counted(note)) };
  }

  /**
   * One page of the videos of a link a guest may see, most recently updated
   * first, with their versions. Visibility is in the query, so a page is full.
   */
  async function resolveShareAssetsAndVersions(
    repo: ScopedRepository,
    link: typeof shareLinks.$inferSelect,
    page: z.infer<typeof pageQuerySchema>,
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

    const keys = keyset({
      list: "share",
      filters: { shareLinkId: link.id },
      sortBy: deliverables.updatedAt,
      id: deliverables.id,
      direction: "desc",
      ...page,
    });
    const rows = await repo
      .select({ asset: deliverables, cursorKey: keys.key })
      .from(deliverables)
      .where(
        and(
          eq(deliverables.workspaceId, link.workspaceId),
          isNull(deliverables.deletedAt),
          ...scope,
          shownToClients(),
          keys.after,
        ),
      )
      .orderBy(...keys.orderBy)
      .limit(keys.fetch);
    const { items, nextCursor } = keys.page(rows, (row) => row.asset.id);
    const assets = items.map((row) => row.asset);

    const shared = await repo
      .select()
      .from(versions)
      .where(
        and(
          eq(versions.workspaceId, link.workspaceId),
          inArray(versions.deliverableId, assets.map((d) => d.id)),
          eq(versions.isClientVisible, true),
          isNull(versions.deletedAt),
        ),
      )
      .orderBy(desc(versions.versionNumber), versions.id);

    return { assets, versions: shared, nextCursor };
  }

  /**
   * What the link offers its visitor, so a page shows only actions that can work.
   * Never says who was asked to decide: that needs a proven address (D10), and
   * `requiresGuestEntry` and `verification` say which step is still missing.
   */
  function visitorRights(link: ShareLinkRow, workspace: { status: WorkspaceStatus }, showsVersion: boolean) {
    const open = showsVersion && isWorkspaceWritable(workspace.status);
    return { canComment: open && linkPermits(link, "comment"), canDecide: open && linkPermits(link, "decide") };
  }

  /** Whether the workspace takes changes. That a bill is late (`past_due`) is not a visitor's to know. */
  const outsideStatus = (workspace: { status: WorkspaceStatus }) => (isWorkspaceWritable(workspace.status) ? "active" : "read_only");

  const guests = new WeakMap<FastifyRequest, Promise<GuestSession | null>>();

  /** The live session of this link's cookie, read once per request. */
  function guestOf(request: FastifyRequest, link: typeof shareLinks.$inferSelect, repo: ScopedRepository) {
    const token = readGuestToken(request.headers.cookie, link.id);
    const found = guests.get(request) ?? (token ? findGuestSession(repo, link.id, token) : Promise.resolve(null));
    guests.set(request, found);
    return found;
  }

  async function requireGuestSession(
    request: FastifyRequest,
    link: typeof shareLinks.$inferSelect,
    repo: ScopedRepository,
  ): Promise<GuestSession> {
    const guest = await guestOf(request, link, repo);
    if (!guest) throw guestSessionRequired();
    return guest;
  }

  /** The guest of this request: named when a valid session says so, else view-only. */
  async function shareAuthz(
    request: FastifyRequest,
    link: typeof shareLinks.$inferSelect,
    repo: ScopedRepository,
  ) {
    const guest = await guestOf(request, link, repo);
    return requireGuestAuthz(deps.db, request, {
      workspaceId: link.workspaceId,
      shareLinkId: link.id,
      sessionId: guest?.sessionId ?? null,
    });
  }

  /** A version of this link, authorized for the guest; anything else answers 404. */
  async function sharedVersion(
    request: FastifyRequest,
    link: typeof shareLinks.$inferSelect,
    repo: ScopedRepository,
    versionId: string,
    action: ResourceAction<"version">,
  ) {
    const authz = await shareAuthz(request, link, repo);
    await authz.authorize({ kind: "version", id: versionId }, action);
    const [version] = await repo
      .select()
      .from(versions)
      .where(and(eq(versions.id, versionId), isNull(versions.deletedAt)))
      .limit(1);
    if (!version) {
      throw new ApiHttpError(404, "VIDEO_NOT_FOUND", "Video not found.");
    }
    return { version, actor: authz.actor };
  }

  return async (app) => {
    // Share entry is limited per IP (route config) and per link, so rotating
    // addresses cannot guess a passcode or flood one link.
    const perLink = (what: string) => {
      const count = app.createRateLimit({
        max: 30,
        timeWindow: 60_000,
        keyGenerator: (request) => `${what}:${(request.params as { token: string }).token}`,
      });
      return async (request: FastifyRequest) => {
        const limit = await count(request);
        if (!limit.isAllowed && limit.isExceeded) {
          throw new ApiHttpError(429, "RATE_LIMITED", "Too many attempts. Try again in a minute.", {
            "Retry-After": String(limit.ttlInSeconds),
          });
        }
      };
    };
    const limitEntries = perLink("share-entry");
    const limitCodes = perLink("share-code");

    /** The registry is staff's; what one link needs beyond that is asked of its own scope. */
    const openRegistry = async (request: FastifyRequest) => {
      const authz = await requireRequestAuthz(deps, request);
      await authz.authorize({ kind: "workspace", id: authz.repo.workspaceId }, "view_share_links");
      return authz;
    };
    const linkParams = z.object({ shareLinkId: z.string().min(1) });
    const loadLink = async (repo: ScopedRepository, id: string) => {
      const [link] = await repo.select().from(shareLinks).where(eq(shareLinks.id, id)).limit(1);
      if (!link) throw new ApiHttpError(404, "SHARE_LINK_NOT_FOUND", "Share link not found.");
      return link;
    };
    /** A canvas is asked about by its project, which a link to one does not carry. */
    const scopeOf = async (repo: ScopedRepository, link: Pick<ShareLinkRow, "scriptId" | "storyboardId" | "canvasId" | "deliverableId" | "projectId">) => {
      if (link.canvasId) {
        const [canvas] = await repo.select({ projectId: canvases.projectId }).from(canvases).where(eq(canvases.id, link.canvasId)).limit(1);
        return { kind: "canvas", id: canvas!.projectId } as const;
      }
      if (link.scriptId) return { kind: "script", id: link.scriptId } as const;
      if (link.storyboardId) return { kind: "storyboard", id: link.storyboardId } as const;
      return link.deliverableId ? ({ kind: "deliverable", id: link.deliverableId } as const) : ({ kind: "project", id: link.projectId! } as const);
    };
    const registryItems = async (authz: RequestAuthz, policy: PolicyContext, links: readonly ShareLinkRow[]) => {
      const facts = await registryFacts(authz.repo, links);
      return links.map((l) => ({
        id: l.id,
        scope: shareScopeWire(l.scopeType),
        mode: l.mode,
        assetId: l.deliverableId,
        projectId: l.projectId,
        ...(l.scriptId === null ? {} : { scriptId: l.scriptId }),
        ...(l.storyboardId === null ? {} : { storyboardId: l.storyboardId }),
        folderName: l.folderName,
        hasPasscode: Boolean(l.passcodeHash),
        expiresAt: l.expiresAt,
        canComment: l.canComment,
        canApprove: l.canApprove,
        canDownload: l.canDownload,
        revokedAt: l.revokedAt,
        rowVersion: l.rowVersion,
        createdAt: l.createdAt,
        ...facts.get(l.id)!,
        _perm: toPerm(authz.allowedActions(policy, { kind: "share_link", id: l.id }), l.rowVersion),
      }));
    };

    app.get("/api/v1/workspace/share-links", { schema: { querystring: shareLinkListQuerySchema } }, async (request) => {
      const authz = await openRegistry(request);
      const { repo } = authz;
      const { projectId, status, scopeType } = request.query;

      const keys = keyset({
        list: "share-links",
        filters: { projectId, status, scopeType },
        sortBy: shareLinks.createdAt,
        id: shareLinks.id,
        direction: "desc",
        limit: request.query.limit,
        cursor: request.query.cursor,
      });
      const revoked = or(eq(shareLinks.status, "revoked"), isNotNull(shareLinks.revokedAt))!;
      const now = new Date();
      // As `shareLinkStatus` reads one row.
      const ofStatus = {
        revoked,
        expired: and(not(revoked), lte(shareLinks.expiresAt, now)),
        active: and(not(revoked), or(isNull(shareLinks.expiresAt), gt(shareLinks.expiresAt, now))),
      };
      const rows = await repo
        .select({ link: shareLinks, cursorKey: keys.key })
        .from(shareLinks)
        .where(
          and(
            linkTargetIsLive(),
            projectId
              ? or(
                  eq(shareLinks.projectId, projectId),
                  inArray(shareLinks.scriptId, repo.select({ id: scripts.id }).from(scripts).where(eq(scripts.projectId, projectId))),
                  inArray(shareLinks.storyboardId, repo.select({ id: storyboards.id }).from(storyboards).where(eq(storyboards.projectId, projectId))),
                  inArray(shareLinks.canvasId, repo.select({ id: canvases.id }).from(canvases).where(eq(canvases.projectId, projectId))),
                )
              : undefined,
            status && ofStatus[status],
            scopeType && eq(shareLinks.scopeType, scopeType),
            keys.after,
          ),
        )
        .orderBy(...keys.orderBy)
        .limit(keys.fetch);
      const { items, nextCursor } = keys.page(rows, (row) => row.link.id);
      const links = items.map((row) => row.link);
      const policy = await authz.load({
        shareLinkIds: links.map((l) => l.id),
        projectIds: projectId ? [projectId] : [],
      });

      return {
        // Creating a link is decided on the project being listed.
        ...(projectId ? { _perm: toPerm(authz.allowedActions(policy, { kind: "project", id: projectId })) } : {}),
        nextCursor,
        shareLinks: await registryItems(authz, policy, links),
      };
    });

    app.get("/api/v1/workspace/share-links/:shareLinkId", { schema: { params: linkParams } }, async (request) => {
      const authz = await openRegistry(request);
      const link = await loadLink(authz.repo, request.params.shareLinkId);
      // As the list: a link to something deleted is not shown until the restore.
      if (!(await showsSomethingLive(authz.repo, link))) throw new ApiHttpError(404, "SHARE_LINK_NOT_FOUND", "Share link not found.");
      const policy = await authz.load({ shareLinkIds: [link.id] });
      const [item] = await registryItems(authz, policy, [link]);
      return { shareLink: { ...item!, ...(await registryGuests(authz.repo, link.id)) } };
    });

    // Whoever may make a link to this work may have the address of one. It opens the link, so taking it is audited.
    app.get("/api/v1/workspace/share-links/:shareLinkId/url", { schema: { params: linkParams } }, async (request) => {
      const authz = await openRegistry(request);
      const { repo } = authz;
      const link = await loadLink(repo, request.params.shareLinkId);
      await authz.authorize(await scopeOf(repo, link), "share_link_create");
      const url = await shareLinkUrl(repo, deps, link);
      await repo.insert(auditLogs).values({
        id: generateId(),
        actorUserId: actorUserId(authz.actor),
        action: "share_link.url_copied",
        targetType: "share_link",
        targetId: link.id,
        ipAddress: getClientIp(request),
        userAgent: getUserAgent(request),
        metadata: {},
      });
      return { url };
    });

    app.patch(
      "/api/v1/workspace/share-links/:shareLinkId",
      { schema: { params: linkParams, body: updateShareLinkSchema } },
      async (request) => {
        const authz = await openRegistry(request);
        const { repo } = authz;
        const { id, ...link } = await loadLink(repo, request.params.shareLinkId);
        await authz.authorize(await scopeOf(repo, link), "share_link_create");
        const { expectedRowVersion, passcode, expiresAt, ...changes } = request.body;
        const updated = await shareLinkCommands.update(repo, {
          shareLinkId: id,
          expectedRowVersion,
          changes: {
            ...changes,
            ...(expiresAt === undefined ? {} : { expiresAt: expiresAt === null ? null : new Date(expiresAt) }),
            ...(passcode === undefined ? {} : { passcode: passcode === null ? null : await hashPasscode(passcode) }),
          },
          audit: { actorUserId: actorUserId(authz.actor), ipAddress: getClientIp(request), userAgent: getUserAgent(request) },
        });
        const [item] = await registryItems(authz, await authz.load({ shareLinkIds: [id] }), [updated]);
        return { shareLink: item };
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
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const userId = actorUserId(authz.actor)!;
        const body = request.body;

        // A folder link without a folder name is a link to the whole project.
        const scopeType =
          body.scope === "canvas" ? "canvas" : body.scope === "script" ? "script" : body.scope === "storyboard" ? "storyboard" : body.scope === "video" ? "deliverable" : body.folderName ? "folder" : "project";
        if (scopeType === "canvas" && !body.projectId) {
          throw new ApiHttpError(400, "SHARE_SCOPE_INCOMPLETE", "Choose the project whose canvas to share.");
        }
        if (scopeType === "script" && !body.scriptId) {
          throw new ApiHttpError(400, "SHARE_SCOPE_INCOMPLETE", "Choose the script to share.");
        }
        if (scopeType === "storyboard" && !body.storyboardId) {
          throw new ApiHttpError(400, "SHARE_SCOPE_INCOMPLETE", "Choose the storyboard to share.");
        }
        if (scopeType === "deliverable" && !body.assetId) {
          throw new ApiHttpError(400, "SHARE_SCOPE_INCOMPLETE", "Choose the video to share.");
        }
        if ((scopeType === "folder" || scopeType === "project") && !body.projectId) {
          throw new ApiHttpError(400, "SHARE_SCOPE_INCOMPLETE", "Choose the project to share.");
        }
        const policy = await authz.authorize(
          scopeType === "canvas"
            ? { kind: "canvas", id: body.projectId! }
            : scopeType === "script"
            ? { kind: "script", id: body.scriptId! }
            : scopeType === "storyboard"
              ? { kind: "storyboard", id: body.storyboardId! }
              : scopeType === "deliverable"
              ? { kind: "deliverable", id: body.assetId! }
              : { kind: "project", id: body.projectId! },
          "share_link_create",
        );
        await assertInWorkspace(repo, "asset", body.assetId);
        await assertInWorkspace(repo, "project", body.projectId);

        // A link to a script or a board names it alone (`share_links_scope_check`): its project is that one's to say.
        const projectId =
          scopeType === "script" || scopeType === "storyboard" || scopeType === "canvas" ? null : scopeType === "deliverable" ? policy.deliverables.get(body.assetId!)!.projectId : body.projectId!;
        // A canvas with nothing on it yet has no row: there is nothing a link to it would show.
        const [canvas] = scopeType === "canvas" ? await repo.select({ id: canvases.id }).from(canvases).where(eq(canvases.projectId, body.projectId!)) : [];
        if (scopeType === "canvas" && !canvas) throw new ApiHttpError(422, "EMPTY_SCOPE", "There is nothing here the client can see yet.");
        const passcode = body.passcode
          ? await hashPasscode(body.passcode)
          : { passcodeHash: null, passcodeAlgo: null };

        const { link: created, token } = await shareLinkCommands.create(repo, {
          tokens: deps.shareTokens,
          values: {
            scopeType,
            mode: body.mode,
            deliverableId: scopeType === "deliverable" ? body.assetId! : null,
            projectId,
            scriptId: scopeType === "script" ? body.scriptId! : null,
            storyboardId: scopeType === "storyboard" ? body.storyboardId! : null,
            folderName: scopeType === "folder" ? body.folderName! : null,
            canvasId: canvas?.id ?? null,
            ...passcode,
            expiresAt: body.expiresAt ? new Date(body.expiresAt) : null,
            canComment: body.canComment,
            // A canvas link shows videos; it is never where one is approved.
            canApprove: scopeType === "canvas" ? false : body.canApprove,
            canDownload: body.canDownload,
            createdById: userId,
          },
          requested: { scope: body.scope, mode: body.mode, assetId: body.assetId ?? null, ...(scopeType === "script" ? { scriptId: body.scriptId! } : {}), ...(scopeType === "storyboard" ? { storyboardId: body.storyboardId! } : {}) },
          audit: { actorUserId: userId, ipAddress: getClientIp(request), userAgent: getUserAgent(request) },
        });

        return reply.status(201).send({
          shareLink: {
            id: created.id,
            scope: shareScopeWire(created.scopeType),
            mode: created.mode,
            canComment: created.canComment,
            canApprove: created.canApprove,
            canDownload: created.canDownload,
            expiresAt: created.expiresAt,
            rowVersion: created.rowVersion,
          },
          token,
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
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const ref = { kind: "share_link", id: request.params.shareLinkId } as const;
        const policy = await authz.load({ shareLinkIds: [ref.id] });
        const decision = authorize(policy, ref, "share_link_revoke");
        // A link in the wrong state goes on to the command, which answers with the
        // current row (§6.6). Revoking also works in a read-only workspace (§5.7).
        if (!decision.allow && decision.reason !== "state") assertAllowed(decision);

        const shareLink = await shareLinkCommands.revoke(repo, {
          shareLinkId: ref.id,
          expectedRowVersion: request.body.expectedRowVersion,
          actor: domainActorFor(authz.actor)!,
          workspaceStatus: policy.workspace.status,
          audit: {
            actorUserId: actorUserId(authz.actor)!,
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
          querystring: pageQuerySchema,
        },
      },
      async (request) => {
        const { link, workspace, repo } = await resolveActiveShareLink(
          request.params.token,
        );
        const guest = await guestOf(request, link, repo);

        const base = {
          workspaceName: workspace.name,
          scope: shareScopeWire(link.scopeType),
          mode: link.mode,
        };
        if (link.passcodeHash && !guest) {
          return {
            ...base,
            requiresPasscode: true,
            requiresGuestEntry: true,
            deliverables: [],
            versions: [],
            comments: [],
            ...(link.scriptId ? { script: null } : {}),
            ...(link.storyboardId ? { storyboard: null } : {}),
            ...(link.canvasId ? { canvas: null } : {}),
            nextCursor: null,
            canComment: false,
            canDecide: false,
            workspaceStatus: outsideStatus(workspace),
          };
        }

        await noteOpened(repo, link);
        const entered = {
          ...base,
          requiresPasscode: false,
          requiresGuestEntry: !guest,
          guest: guest ? { name: guest.name, email: guest.email } : null,
          // About the caller's own session alone (B6-PLAN §5.2).
          ...(guest ? { verification: { email: guest.email, verified: guest.verified } } : {}),
        };
        if (link.canvasId) {
          const canvas = await sharedCanvas(await shareAuthz(request, link, repo), link.canvasId);
          return {
            ...entered,
            deliverables: [],
            versions: [],
            comments: [],
            canvas,
            nextCursor: null,
            ...visitorRights(link, workspace, canvas !== null),
            canDecide: false,
            workspaceStatus: outsideStatus(workspace),
          };
        }
        if (link.storyboardId) {
          const storyboard = await sharedStoryboard(await shareAuthz(request, link, repo), link.storyboardId);
          return {
            ...entered,
            deliverables: [],
            versions: [],
            comments: [],
            storyboard,
            nextCursor: null,
            ...visitorRights(link, workspace, storyboard !== null),
            workspaceStatus: outsideStatus(workspace),
          };
        }
        if (link.scriptId) {
          const script = await sharedScript(await shareAuthz(request, link, repo), link.scriptId);
          return {
            ...entered,
            deliverables: [],
            versions: [],
            comments: [],
            script,
            nextCursor: null,
            ...visitorRights(link, workspace, script !== null),
            workspaceStatus: outsideStatus(workspace),
          };
        }
        const { assets, versions: shared, nextCursor } = await resolveShareAssetsAndVersions(repo, link, request.query);
        const authz = await shareAuthz(request, link, repo);
        const media = await externalMedia(
          authz,
          {
            deliverableIds: assets.map((asset) => asset.id),
            versionIds: shared.map((v) => v.id),
            withComments: true,
          },
          deps.storage,
        );

        return {
          ...entered,
          deliverables: media.deliverables,
          versions: media.versions,
          comments: media.comments,
          nextCursor,
          ...visitorRights(link, workspace, media.versions.length > 0),
          workspaceStatus: outsideStatus(workspace),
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

        await limitEntries(request);

        const typed = request.body.passcode ?? "";
        const checked = link.passcodeHash ? await checkPasscode(typed, { ...link, passcodeHash: link.passcodeHash }) : { ok: true };
        if (!checked.ok) throw invalidPasscode();

        const { name, email } = request.body;
        const { token } = await enterShareLink(
          repo,
          { shareLinkId: link.id, email, name },
          { typed, checkedHash: link.passcodeHash, rehash: checked.rehash },
        );

        reply.header(
          "Set-Cookie",
          guestCookie({
            shareLinkId: link.id,
            shareToken: request.params.token,
            token,
            secure: deps.domainConfig.nodeEnv === "production",
          }),
        );
        return { authenticated: true, guest: { name, email } };
      },
    );

    const codeLimits = {
      config: { rateLimit: { max: 10, timeWindow: 60_000 } },
    } as const;

    // The answer never depends on whether the address has a seat.
    app.post(
      "/api/v1/share/:token/verification",
      { schema: { params: z.object({ token: z.string().min(1) }) }, ...codeLimits },
      async (request, reply) => {
        const { link, workspace, repo } = await resolveActiveShareLink(request.params.token);
        const { sessionId } = await requireGuestSession(request, link, repo);
        await limitCodes(request);
        await requestGuestCode(repo, { shareLinkId: link.id, sessionId, workspaceName: workspace.name }, deps.sendGuestCode);
        return reply.status(202).send({ sent: true });
      },
    );

    app.post(
      "/api/v1/share/:token/verification/confirm",
      { schema: { params: z.object({ token: z.string().min(1) }), body: guestCodeSchema }, ...codeLimits },
      async (request) => {
        const { link, repo } = await resolveActiveShareLink(request.params.token);
        const { sessionId, email } = await requireGuestSession(request, link, repo);
        await limitCodes(request);
        await confirmGuestCode(repo, {
          shareLinkId: link.id,
          sessionId,
          code: request.body.code,
          audit: { actorUserId: null, ipAddress: getClientIp(request), userAgent: getUserAgent(request) },
        });
        return { verification: { email, verified: true } };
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
          await requireGuestSession(request, link, repo);
        }
        if (!deps.storage) {
          throw new ApiHttpError(503, "STORAGE_UNAVAILABLE", "Storage not configured.");
        }

        const { version } = await sharedVersion(request, link, repo, request.params.versionId, "view");
        if (!version.hlsMasterKey) {
          throw new ApiHttpError(404, "HLS_NOT_READY", "HLS preview not available.");
        }

        requireDerivedFolder(version.hlsMasterKey, link.workspaceId);
        const rawMaster = await readManifest(deps.storage, version.hlsMasterKey, deps.redis);
        const rewritten = rewriteMasterPlaylist(
          rawMaster,
          (variantPath) =>
            `/api/v1/share/${encodeURIComponent(request.params.token)}/hls/${encodeURIComponent(version.id)}/${variantPath}`,
        );

        // The answer holds signed addresses, or leads to them: no cache but the server's own keeps one.
        return reply
          .header("Content-Type", "application/vnd.apple.mpegurl")
          .header("Cache-Control", "private, no-store")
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
          await requireGuestSession(request, link, repo);
        }
        const storage = deps.storage;
        if (!storage) {
          throw new ApiHttpError(503, "STORAGE_UNAVAILABLE", "Storage not configured.");
        }

        const { version } = await sharedVersion(request, link, repo, request.params.versionId, "view");

        const prefix = requireDerivedFolder(version.hlsMasterKey, link.workspaceId);
        const rawVariant = await readManifest(storage, `${prefix}/${request.params.variantName}`, deps.redis);
        const ttl = getQuantizedPresignTtl();
        const rewritten = await rewriteVariantPlaylist(rawVariant, (relPath) =>
          storage.presignGetObject(`${prefix}/${relPath}`, ttl),
        );

        // The answer holds signed addresses, or leads to them: no cache but the server's own keeps one.
        return reply
          .header("Content-Type", "application/vnd.apple.mpegurl")
          .header("Cache-Control", "private, no-store")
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
        const { link, repo } = await resolveActiveShareLink(request.params.token);
        const guest = await requireGuestSession(request, link, repo);
        const { version } = await sharedVersion(request, link, repo, request.params.versionId, "comment");
        refuseAnnotation(request.body);

        const { comment } = await createComment(repo, {
          subject: { kind: "version", id: version.id, durationFrames: version.durationFrames },
          author: { kind: "guest", shareLinkId: link.id, sessionId: guest.sessionId, email: guest.email, name: guest.name },
          body: request.body.body,
          frame: request.body.frame,
          parentId: request.body.parentId,
        });

        const media = await externalMedia(await shareAuthz(request, link, repo), {
          deliverableIds: [version.deliverableId],
          versionIds: [version.id],
          withComments: true,
        });
        return reply
          .status(201)
          .send({ comment: media.comments.find((c) => c.id === comment.id), annotation: null });
      },
    );

    app.post(
      "/api/v1/share/:token/script-versions/:versionId/comments",
      { schema: { params: z.object({ token: z.string().min(1), versionId: z.string().min(1) }), body: createScriptVersionCommentSchema } },
      async (request, reply) => {
        const { link, repo } = await resolveActiveShareLink(request.params.token);
        const guest = await requireGuestSession(request, link, repo);
        const authz = await shareAuthz(request, link, repo);
        const ref = { kind: "script_version", id: request.params.versionId } as const;
        const policy = await authz.load({ scriptVersionIds: [ref.id] });
        if (!authorize(policy, ref, "view").allow) throw versionGone();
        authz.assert(policy, ref, "comment");
        const { body, parentId, blockId = null } = request.body;
        const content = await outsideDocument(authz, ref.id);
        assertBlock(content, blockId);
        const { comment } = await createComment(repo, {
          subject: { ...ref, scriptId: policy.scriptVersions.get(ref.id)!.scriptId, blockId },
          author: { kind: "guest", shareLinkId: link.id, sessionId: guest.sessionId, email: guest.email, name: guest.name },
          body,
          parentId,
        });
        return reply.status(201).send({ comment: (await outsideScriptComments(authz, [comment.id], content))[0] });
      },
    );

    app.post(
      "/api/v1/share/:token/storyboard-versions/:versionId/comments",
      { schema: { params: z.object({ token: z.string().min(1), versionId: z.string().min(1) }), body: createStoryboardCommentSchema } },
      async (request, reply) => {
        const { link, repo } = await resolveActiveShareLink(request.params.token);
        const guest = await requireGuestSession(request, link, repo);
        const authz = await shareAuthz(request, link, repo);
        const ref = { kind: "storyboard_version", id: request.params.versionId } as const;
        const policy = await authz.load({ storyboardVersionIds: [ref.id] });
        if (!authorize(policy, ref, "view").allow) throw storyboardVersionGone();
        authz.assert(policy, ref, "comment");
        const { body, parentId, frameId = null } = request.body;
        const { comment } = await createComment(repo, {
          subject: { ...ref, storyboardId: policy.storyboardVersions.get(ref.id)!.storyboardId, frameId },
          author: { kind: "guest", shareLinkId: link.id, sessionId: guest.sessionId, email: guest.email, name: guest.name },
          body,
          parentId,
        });
        const frames = (await outsideStoryboardVersion(authz, ref.id, undefined))?.frames ?? [];
        return reply.status(201).send({ comment: (await outsideStoryboardComments(authz, [comment.id], frames))[0] });
      },
    );

    /** A board version this guest may download now: the link and the version both allow it. */
    async function downloadableBoard(request: FastifyRequest, link: ShareLinkRow, repo: ScopedRepository, versionId: string) {
      const authz = await shareAuthz(request, link, repo);
      const ref = { kind: "storyboard_version", id: versionId } as const;
      const policy = await authz.load({ storyboardVersionIds: [versionId] });
      if (!authorize(policy, ref, "view").allow) throw storyboardVersionGone();
      authz.assert(policy, ref, "download");
      return { storyboardId: policy.storyboardVersions.get(versionId)!.storyboardId };
    }

    // A guest's PDF is the client's: it names no script, task or video.
    app.post(
      "/api/v1/share/:token/storyboard-versions/:versionId/exports",
      {
        schema: { params: z.object({ token: z.string().min(1), versionId: z.string().min(1) }), body: createStoryboardExportSchema.pick({ layout: true }) },
        config: { rateLimit: { max: 30, timeWindow: 60_000 } },
      },
      async (request, reply) => {
        const { link, repo } = await resolveActiveShareLink(request.params.token);
        const { sessionId } = await requireGuestSession(request, link, repo);
        const { versionId } = request.params;
        const { storyboardId } = await downloadableBoard(request, link, repo, versionId);
        const made = await storyboardCommands.requestExport(
          repo,
          { audit: { actorUserId: null, ipAddress: getClientIp(request), userAgent: getUserAgent(request) }, guest: { shareLinkId: link.id, sessionId } },
          { storyboardId, versionId, layout: request.body.layout, audience: "client" },
        );
        return reply.status(202).send({ export: await storyboardExportWire(made, deps.storage, originalTtl(await shareAuthz(request, link, repo).then((a) => a.actor))) });
      },
    );

    app.get(
      "/api/v1/share/:token/storyboard-exports/:exportId",
      { schema: { params: z.object({ token: z.string().min(1), exportId: z.string().min(1) }) } },
      async (request) => {
        const { link, repo } = await resolveActiveShareLink(request.params.token);
        const { sessionId } = await requireGuestSession(request, link, repo);
        const [row] = await repo
          .select()
          .from(storyboardExports)
          .where(
            and(
              eq(storyboardExports.id, request.params.exportId),
              eq(storyboardExports.shareLinkId, link.id),
              eq(storyboardExports.guestSessionId, sessionId),
              gt(storyboardExports.expiresAt, new Date()),
            ),
          );
        if (!row) throw new ApiHttpError(404, "EXPORT_NOT_FOUND", "Export not found.");
        await downloadableBoard(request, link, repo, row.storyboardVersionId);
        // Outside the team an address is short-lived, as every download of theirs is (§5.8).
        const { actor } = await shareAuthz(request, link, repo);
        return { export: await storyboardExportWire(row, deps.storage, originalTtl(actor)) };
      },
    );

    // A guest decides only after the code was entered in this session (D10). `authorize`
    // says so first, and the command reads the link and the session again under its locks.
    app.post(
      "/api/v1/share/:token/review-requests/:requestId/decisions",
      {
        schema: {
          params: z.object({ token: z.string().min(1), requestId: z.string().min(1) }),
          body: decideReviewRequestSchema,
        },
      },
      async (request, reply) => {
        const { link, repo } = await resolveActiveShareLink(request.params.token);
        const guest = await requireGuestSession(request, link, repo);
        const authz = await shareAuthz(request, link, repo);
        const policy = await authorizeDecisionAccess(authz, request.params.requestId);
        const project = (full: Awaited<ReturnType<typeof reviews.decide>>): object => ({
          version: { id: full.version.id, reviewStatus: externalStatus(full.reviewRequest.status, full.version.reviewStatus) },
        });
        return idempotently(repo, request, reply, guest.sessionId, async (complete) => {
          assertDecidable(authz, policy, request.params.requestId, request.body.decision);
          const full = await reviews.decide(repo, {
            requestId: request.params.requestId,
            decision: request.body.decision,
            reason: request.body.reason,
            expectedRowVersion: request.body.expectedRowVersion,
            actor: authz.actor,
            guestSessionId: guest.sessionId,
            workspaceStatus: policy.workspace.status,
            audit: { actorUserId: null, ipAddress: getClientIp(request), userAgent: getUserAgent(request) },
            complete: (tx, body) => complete(tx, project(body as Awaited<ReturnType<typeof reviews.decide>>)),
          });
          return project(full);
        });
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
          await requireGuestSession(request, link, repo);
        }
        const { version, actor } = await sharedVersion(request, link, repo, request.params.versionId, "download");
        if (!deps.storage) {
          throw new ApiHttpError(
            503,
            "STORAGE_UNAVAILABLE",
            "Object storage is not configured.",
          );
        }
        const [asset] = await repo
          .select({ name: deliverables.name })
          .from(deliverables)
          .where(eq(deliverables.id, version.deliverableId))
          .limit(1);

        const safeFileName =
          version.originalFileName ??
          `${asset!.name.replace(/[^a-zA-Z0-9._-]+/g, "-")}-v${version.versionNumber}.mp4`;
        const downloadUrl = await deps.storage.presignGetObject(
          requireOwnObjectKey(version.originalKey, link.workspaceId),
          originalTtl(actor),
          safeFileName,
        );
        const source = { actorUserId: null, ipAddress: getClientIp(request), userAgent: getUserAgent(request) };
        await auditDownloads(repo, actor, source, "share_link", [version]);
        return { downloadUrl };
      },
    );
  };
}
