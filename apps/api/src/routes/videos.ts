import type { AppAuth } from "@repo/auth";
import {
  actorUserId,
  authorize,
  clientDeliverableCondition,
  loadViewData,
  toClientView,
  toPerm,
  toStaffView,
  visibleDeliverableCondition,
  type PolicyContext,
  type ResourceAction,
  type ResourceKind,
  type ResourceRef,
} from "@repo/authz";
import {
  and,
  asc,
  auditLogs,
  comments,
  count,
  deliverables,
  desc,
  eq,
  generateId,
  hasVersion,
  guestIdentities,
  inArray,
  isNull,
  keyset,
  reviewRequests,
  users,
  versions,
  videoAnnotations,
  workspaceMembers,
  type Database,
  type ScopedRepository,
} from "@repo/db";
import {
  createVideoCommentSchema,
  setPayableEditorSchema,
  updateVideoVisibilitySchema,
  videoListQuerySchema,
  commentPageQuerySchema,
  REVIEW_OPEN_CODE,
  REVIEW_OPEN_REASON,
  type FolderCounts,
} from "@repo/shared";
import {
  getQuantizedPresignTtl,
  isWorkspaceDerivedKey,
  type StorageClient,
} from "@repo/storage";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { createComment, refuseAnnotation, setCommentResolved } from "../commands/comments.js";
import { reviews } from "../commands/reviews.js";
import { deleteDeliverable, deleteVersion, setDeliverableArchived } from "../commands/deliverables.js";
import { setPayableEditor } from "../commands/payable-editor.js";
import { derivedKeyOrNull, ownObjectKeyOrNull, requireDerivedFolder, requireOwnObjectKey } from "../lib/derived-keys.js";
import { externalMedia } from "../lib/external-media.js";
import { ApiHttpError } from "../lib/errors.js";
import { toAssetWire, toCommentWire, toVersionWire } from "../lib/media-wire.js";
import { getClientIp, getUserAgent } from "../middleware/auth-tenant.js";
import { assertAllowed, requireRequestAuthz, type RequestAuthz } from "../middleware/authz.js";
import {
  rewriteMasterPlaylist,
  rewriteVariantPlaylist,
  rewriteVttSprite,
} from "../services/hls-rewriter.js";
import type { VideoQueueHandle } from "../services/video-queue.js";
import type { NotificationService } from "../services/notifications.js";

export interface VideoRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  storage?: StorageClient;
  videoQueue?: VideoQueueHandle;
  notificationService?: NotificationService;
}


function requireStorage(storage?: StorageClient): StorageClient {
  if (!storage) {
    throw new ApiHttpError(
      503,
      "STORAGE_UNAVAILABLE",
      "Object storage client is not configured.",
    );
  }
  return storage;
}

const auditSource = (request: FastifyRequest, authz: RequestAuthz) => ({
  actorUserId: actorUserId(authz.actor),
  ipAddress: getClientIp(request),
  userAgent: getUserAgent(request),
});

const permOf = <K extends ResourceKind>(
  authz: RequestAuthz,
  policy: PolicyContext,
  ref: ResourceRef & { readonly kind: K },
  rowVersion?: number,
) => toPerm(authz.allowedActions(policy, ref), rowVersion);

export function createVideoRoutes(deps: VideoRoutesDeps): FastifyPluginAsyncZod {
  /** A live version and its deliverable; call only after `authorize` allowed it. */
  async function versionRow(repo: ScopedRepository, versionId: string) {
    const [row] = await repo
      .select({ version: versions, asset: deliverables })
      .from(versions)
      .innerJoin(deliverables, eq(versions.deliverableId, deliverables.id))
      .where(and(eq(versions.id, versionId), isNull(versions.deletedAt), isNull(deliverables.deletedAt)))
      .limit(1);
    if (!row) {
      throw new ApiHttpError(404, "VIDEO_NOT_FOUND", "Video version not found.");
    }
    return row;
  }

  async function versionFor(
    request: FastifyRequest,
    versionId: string,
    action: ResourceAction<"version">,
  ) {
    const authz = await requireRequestAuthz(deps, request);
    await authz.authorize({ kind: "version", id: versionId }, action);
    return { authz, ...(await versionRow(authz.repo, versionId)) };
  }

  /**
   * One client-facing switch of a version. The row is locked so that `before` is
   * what this change replaced, and the audit row commits with it or not at all.
   * Hiding a version also takes the locks of a review command, in the order of
   * ARCHITECTURE §6.6 (deliverable, open requests, version), and is refused while
   * a client-stage request is open on it: that request names people who could no
   * longer open it. An internal request does not block it: no client can see one.
   */
  async function toggleVersion(
    request: FastifyRequest,
    authz: RequestAuthz,
    versionId: string,
    change: {
      column: "isClientVisible" | "clientDownloadEnabled";
      value: boolean;
      action: "version.client_visibility_changed" | "version.download_access_changed";
    },
  ) {
    return authz.repo.transaction(async (tx) => {
      const live = and(eq(versions.id, versionId), isNull(versions.deletedAt));
      if (change.column === "isClientVisible" && !change.value) {
        const [found] = await tx
          .select({ deliverableId: versions.deliverableId })
          .from(versions)
          .where(live)
          .limit(1);
        if (!found) throw new ApiHttpError(404, "VIDEO_NOT_FOUND", "Video version not found.");
        const [deliverable] = await tx
          .select({ deletedAt: deliverables.deletedAt })
          .from(deliverables)
          .where(eq(deliverables.id, found.deliverableId))
          .limit(1)
          .for("update");
        if (!deliverable || deliverable.deletedAt !== null) {
          throw new ApiHttpError(404, "VIDEO_NOT_FOUND", "Video version not found.");
        }
        const open = await tx
          .select({ stage: reviewRequests.stage })
          .from(reviewRequests)
          .where(and(eq(reviewRequests.versionId, versionId), eq(reviewRequests.status, "open")))
          .orderBy(reviewRequests.id)
          .for("update");
        if (open.some((row) => row.stage === "client")) {
          throw new ApiHttpError(409, REVIEW_OPEN_CODE, REVIEW_OPEN_REASON);
        }
      }
      const [current] = await tx.select().from(versions).where(live).for("update");
      if (!current) throw new ApiHttpError(404, "VIDEO_NOT_FOUND", "Video version not found.");
      const before = current[change.column];
      const [updated] = await tx
        .update(versions)
        .set({ [change.column]: change.value, updatedAt: new Date() })
        .where(live)
        .returning();
      if (before !== change.value) {
        await tx.insert(auditLogs).values({
          id: generateId(),
          workspaceId: tx.workspaceId,
          actorUserId: actorUserId(authz.actor),
          action: change.action,
          targetType: "version",
          targetId: versionId,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: { before, after: change.value },
        });
      }
      return updated!;
    });
  }

  /**
   * The live deliverables of a project (narrowed to one folder), newest versions
   * first, with one policy context for all of them. Throws unless the project is
   * visible. A fixed number of queries whatever the size.
   */
  async function projectMedia(
    authz: RequestAuthz,
    projectId: string,
    folder: { folderName?: string; unfiled?: boolean } = {},
  ) {
    const { repo } = authz;
    const conditions = [eq(deliverables.projectId, projectId), isNull(deliverables.deletedAt)];
    if (folder.folderName) conditions.push(eq(deliverables.folderName, folder.folderName));
    else if (folder.unfiled) conditions.push(isNull(deliverables.folderName));

    const assets = await repo
      .select()
      .from(deliverables)
      .where(and(...conditions))
      .orderBy(desc(deliverables.updatedAt));
    const assetIds = assets.map((asset) => asset.id);
    const versionRows = await repo
      .select()
      .from(versions)
      .where(and(inArray(versions.deliverableId, assetIds), isNull(versions.deletedAt)))
      .orderBy(desc(versions.versionNumber));

    const policy = await authz.load({
      projectIds: [projectId],
      deliverableIds: assetIds,
      versionIds: versionRows.map((v) => v.id),
    });
    authz.assert(policy, { kind: "project", id: projectId }, "view");

    const may = (kind: "deliverable" | "version", id: string) =>
      authorize(policy, { kind, id }, "view").allow;
    return {
      policy,
      assets: assets.filter((asset) => may("deliverable", asset.id)),
      versions: versionRows.filter((v) => may("version", v.id)),
    };
  }

  /**
   * One page of the deliverables of a project the caller may see, most recently
   * updated first, with their versions, and the folder counts of everything they
   * may see. Visibility is in the query, so a page is full however many rows are
   * hidden; `authorize` still decides each row returned.
   */
  async function deliverablePage(authz: RequestAuthz, projectId: string, query: z.infer<typeof videoListQuerySchema>) {
    const { repo, actor } = authz;
    const scope = await authz.authorize({ kind: "project", id: projectId }, "view");
    const visible = and(
      eq(deliverables.projectId, projectId),
      isNull(deliverables.deletedAt),
      // Planned videos are in `GET …/edited` only.
      hasVersion(),
      actor.kind === "client" ? clientDeliverableCondition(scope) : visibleDeliverableCondition(scope),
    );
    const { cursor, limit, ...filters } = query;
    const keys = keyset({
      list: "videos",
      filters: { projectId, ...filters },
      sortBy: deliverables.updatedAt,
      id: deliverables.id,
      direction: "desc",
      limit,
      cursor,
    });
    const rows = await repo
      .select({ asset: deliverables, cursorKey: keys.key })
      .from(deliverables)
      .where(
        and(
          visible,
          query.folderName
            ? eq(deliverables.folderName, query.folderName)
            : query.unfiled
              ? isNull(deliverables.folderName)
              : undefined,
          query.archived === undefined ? undefined : eq(deliverables.isArchived, query.archived === "true"),
          keys.after,
        ),
      )
      .orderBy(...keys.orderBy)
      .limit(keys.fetch);
    const { items, nextCursor } = keys.page(rows, (row) => row.asset.id);
    const assets = items.map((row) => row.asset);
    const assetIds = assets.map((asset) => asset.id);
    const versionRows = await repo
      .select()
      .from(versions)
      .where(and(inArray(versions.deliverableId, assetIds), isNull(versions.deletedAt)))
      .orderBy(desc(versions.versionNumber));
    const policy = await authz.load({
      projectIds: [projectId],
      deliverableIds: assetIds,
      versionIds: versionRows.map((v) => v.id),
    });

    const groups = await repo
      .select({ folderName: deliverables.folderName, isArchived: deliverables.isArchived, total: count() })
      .from(deliverables)
      .where(visible)
      .groupBy(deliverables.folderName, deliverables.isArchived)
      .orderBy(asc(deliverables.folderName));
    const folderCounts: FolderCounts = { all: 0, unfiled: 0, archived: 0, folders: [] };
    for (const group of groups) {
      if (group.isArchived) {
        folderCounts.archived += group.total;
        continue;
      }
      folderCounts.all += group.total;
      if (group.folderName === null) folderCounts.unfiled += group.total;
      else folderCounts.folders.push({ folderName: group.folderName, count: group.total });
    }

    const may = (kind: "deliverable" | "version", id: string) => authorize(policy, { kind, id }, "view").allow;
    return {
      policy,
      assets: assets.filter((asset) => may("deliverable", asset.id)),
      versions: versionRows.filter((v) => may("version", v.id)),
      folderCounts,
      nextCursor,
    };
  }

  async function deleteStoredFiles(rows: (typeof versions.$inferSelect)[]) {
    const keys = rows
      .flatMap((v) => [
        // A poisoned key must never make this delete another workspace's object.
        ownObjectKeyOrNull(v.originalKey, v.workspaceId),
        ...[v.hlsMasterKey, v.posterKey, v.vttSpriteKey].filter((key) => isWorkspaceDerivedKey(key, v.workspaceId)),
      ])
      .filter((key): key is string => Boolean(key));
    if (!deps.storage || keys.length === 0) return;
    try {
      await deps.storage.deleteObjects(keys);
    } catch {
      // The rows are already gone; the orphan purge picks up what is left.
    }
  }

  return async (app) => {
    app.get(
      "/api/v1/workspace/projects/:projectId/videos",
      {
        schema: {
          params: z.object({ projectId: z.string().min(1) }),
          querystring: videoListQuerySchema,
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { projectId } = request.params;
        const media = await deliverablePage(authz, projectId, request.query);
        const { folderCounts, nextCursor } = media;

        // Clients get the projections: no keys, no uploader ids, no internal review.
        if (authz.actor.kind === "client") {
          const external = await externalMedia(
            authz,
            {
              projectIds: [projectId],
              deliverableIds: media.assets.map((asset) => asset.id),
              versionIds: media.versions.map((v) => v.id),
            },
            deps.storage,
          );
          return {
            assets: external.deliverables.map((deliverable) => ({
              ...deliverable,
              versions: external.versions.filter((v) => v.deliverableId === deliverable.id),
            })),
            nextCursor,
            folderCounts,
          };
        }

        const versionsByAsset = new Map<string, typeof media.versions>();
        for (const v of media.versions) {
          const list = versionsByAsset.get(v.deliverableId) ?? [];
          list.push(v);
          versionsByAsset.set(v.deliverableId, list);
        }

        return {
          assets: media.assets.map((asset) => {
            const own = versionsByAsset.get(asset.id) ?? [];
            return {
              ...toAssetWire(asset, { isClientVisible: own.some((v) => v.isClientVisible) }),
              isArchived: asset.isArchived,
              _perm: permOf(authz, media.policy, { kind: "deliverable", id: asset.id }, asset.rowVersion),
              versions: own.map((v) => ({
                ...toVersionWire(v),
                _perm: permOf(authz, media.policy, { kind: "version", id: v.id }, v.rowVersion),
              })),
            };
          }),
          nextCursor,
          folderCounts,
          _perm: permOf(authz, media.policy, { kind: "project", id: projectId }),
        };
      },
    );

    app.get(
      "/api/v1/workspace/projects/:projectId/folders/download",
      {
        schema: {
          params: z.object({ projectId: z.string().min(1) }),
          querystring: z.object({
            folderName: z.string().trim().min(1).max(120).optional(),
            unfiled: z.coerce.boolean().optional(),
          }),
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const media = await projectMedia(authz, request.params.projectId, request.query);
        const storage = requireStorage(deps.storage);

        // The newest version with a file; if the caller may not download it, no older one stands in.
        const latestByAsset = new Map<string, (typeof media.versions)[number]>();
        for (const v of media.versions) {
          if (v.processingStatus !== "uploading" && !latestByAsset.has(v.deliverableId)) {
            latestByAsset.set(v.deliverableId, v);
          }
        }

        const files: Array<{
          assetId: string;
          versionId: string;
          title: string;
          fileName: string;
          downloadUrl: string;
        }> = [];

        for (const asset of [...media.assets].sort((a, b) => a.name.localeCompare(b.name))) {
          const latest = latestByAsset.get(asset.id);
          if (!latest) continue;
          if (!authorize(media.policy, { kind: "version", id: latest.id }, "download").allow) continue;
          // A stored key that leaves this workspace is left out, never signed.
          const originalKey = ownObjectKeyOrNull(latest.originalKey, authz.repo.workspaceId);
          if (!originalKey) continue;
          const fileName = latest.originalFileName ?? (originalKey.split("/").pop() || asset.name);
          const downloadUrl = await storage.presignGetObject(originalKey, 900, fileName);
          files.push({
            assetId: asset.id,
            versionId: latest.id,
            title: asset.name,
            fileName,
            downloadUrl,
          });
        }

        return { files };
      },
    );

    app.patch(
      "/api/v1/workspace/videos/versions/:versionId/visibility",
      {
        schema: {
          params: z.object({ versionId: z.string().min(1) }),
          body: updateVideoVisibilitySchema,
        },
      },
      async (request) => {
        const { authz, version } = await versionFor(request, request.params.versionId, "set_client_visible");
        const updated = await toggleVersion(request, authz, version.id, {
          column: "isClientVisible",
          value: request.body.isClientVisible,
          action: "version.client_visibility_changed",
        });

        return { version: toVersionWire(updated) };
      },
    );

    app.get(
      "/api/v1/workspace/videos/versions/:versionId",
      {
        schema: {
          params: z.object({ versionId: z.string().min(1) }),
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo, actor } = authz;
        const ref = { kind: "version", id: request.params.versionId } as const;
        const policy = await authz.load({ versionIds: [ref.id] });
        authz.assert(policy, ref, "view");
        const row = await versionRow(repo, ref.id);

        const allVersions = await repo
          .select()
          .from(versions)
          .where(and(eq(versions.deliverableId, row.asset.id), isNull(versions.deletedAt)))
          .orderBy(desc(versions.versionNumber));

        // Clients get the projections: no keys, no uploader ids, no internal review.
        if (actor.kind === "client") {
          const media = await externalMedia(
            authz,
            {
              deliverableIds: [row.asset.id],
              versionIds: allVersions.map((v) => v.id),
            },
            deps.storage,
          );
          return {
            deliverable: media.deliverables[0]!,
            version: media.versions.find((v) => v.id === ref.id)!,
            versions: media.versions,
          };
        }

        const uploaderRows = await repo
          .select({ versionId: versions.id, name: users.name, role: workspaceMembers.role })
          .from(versions)
          .leftJoin(users, eq(users.id, versions.uploadedBy))
          .leftJoin(workspaceMembers, eq(workspaceMembers.userId, versions.uploadedBy))
          .where(and(eq(versions.deliverableId, row.asset.id), isNull(versions.deletedAt)));
        const uploaders = new Map(
          uploaderRows.map((r) => [r.versionId, r.name === null ? null : { name: r.name, role: r.role }]),
        );
        const staffVersion = (v: typeof versions.$inferSelect) => ({
          ...toVersionWire(v),
          uploadedBy: uploaders.get(v.id) ?? null,
        });

        const annotations = await repo
          .select()
          .from(videoAnnotations)
          .where(eq(videoAnnotations.versionId, row.version.id))
          .orderBy(asc(videoAnnotations.timestampMs));

        const posterUrl =
          derivedKeyOrNull(row.version.posterKey, authz.repo.workspaceId) && deps.storage
            ? await deps.storage.presignGetObject(
                row.version.posterKey!,
                getQuantizedPresignTtl(),
              )
            : null;

        const perm = (kind: "version" | "deliverable" | "review_request", id: string, rowVersion?: number) =>
          toPerm(authz.allowedActions(policy, { kind, id }), rowVersion);

        const open = await reviews.loadOpenRequestView(repo, row.version.id);
        const openRequest = open
          ? { ...open, _perm: perm("review_request", open.id, open.rowVersion) }
          : null;

        return {
          asset: {
            ...toAssetWire(row.asset, {
              isClientVisible: allVersions.some((v) => v.isClientVisible),
            }),
            isArchived: row.asset.isArchived,
            _perm: perm("deliverable", row.asset.id, row.asset.rowVersion),
          },
          version: {
            ...staffVersion(row.version),
            _perm: perm("version", row.version.id, row.version.rowVersion),
          },
          versions: allVersions.map(staffVersion),
          posterUrl,
          annotations,
          openRequest,
          decisions: await reviews.loadDecisions(repo, row.version.id),
        };
      },
    );

    // The comments of one version, oldest first; the player reads every page and places them by frame.
    app.get(
      "/api/v1/workspace/videos/versions/:versionId/comments",
      {
        schema: {
          params: z.object({ versionId: z.string().min(1) }),
          querystring: commentPageQuerySchema,
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo, actor } = authz;
        const ref = { kind: "version", id: request.params.versionId } as const;
        await authz.authorize(ref, "view");

        const keys = keyset({
          list: "comments",
          filters: { versionId: ref.id },
          sortBy: comments.createdAt,
          id: comments.id,
          direction: "asc",
          ...request.query,
        });
        const rows = await repo
          .select({ comment: comments, authorName: users.name, guestName: guestIdentities.displayName, cursorKey: keys.key })
          .from(comments)
          .leftJoin(users, eq(comments.authorUserId, users.id))
          // Joined, so a guest note costs no extra query.
          .leftJoin(guestIdentities, eq(guestIdentities.id, comments.guestIdentityId))
          .where(
            and(
              eq(comments.versionId, ref.id),
              // Clients read client notes only (a deleted one stays, emptied); staff see no deleted ones.
              actor.kind === "client" ? eq(comments.audience, "client") : isNull(comments.deletedAt),
              keys.after,
            ),
          )
          .orderBy(...keys.orderBy)
          .limit(keys.fetch);
        const { items, nextCursor } = keys.page(rows, (row) => row.comment.id);
        const commentIds = items.map((row) => row.comment.id);

        if (actor.kind === "client") {
          const media = await externalMedia(authz, { deliverableIds: [], versionIds: [], commentIds });
          return { comments: media.comments, nextCursor };
        }

        const row = await versionRow(repo, ref.id);
        const policy = await authz.load({ commentIds });
        const may = (id: string) => authorize(policy, { kind: "comment", id }, "view").allow;
        return {
          comments: items
            .filter(({ comment }) => may(comment.id))
            .map(({ comment, authorName, guestName }) => ({
              ...toCommentWire(comment, row.version, guestName),
              authorName,
              authorDisplayName: authorName ?? guestName ?? "Reviewer",
              _perm: toPerm(authz.allowedActions(policy, { kind: "comment", id: comment.id })),
            })),
          nextCursor,
        };
      },
    );

    app.get(
      "/api/v1/workspace/videos/versions/:versionId/download",
      {
        schema: {
          params: z.object({ versionId: z.string().min(1) }),
        },
      },
      async (request) => {
        const row = await versionFor(request, request.params.versionId, "download");
        const storage = requireStorage(deps.storage);
        const originalKey = requireOwnObjectKey(row.version.originalKey, row.authz.repo.workspaceId);
        // Sessions store the real name; older rows only have a key to take it from.
        const origName =
          row.version.originalFileName ??
          originalKey.split("/").pop() ??
          `${row.asset.name}-v${row.version.versionNumber}.mp4`;
        const downloadUrl = await storage.presignGetObject(
          originalKey,
          900,
          origName,
        );
        return { downloadUrl };
      },
    );

    app.patch(
      "/api/v1/workspace/videos/versions/:versionId/download-access",
      {
        schema: {
          params: z.object({ versionId: z.string().min(1) }),
          body: z.object({ clientDownloadEnabled: z.boolean() }),
        },
      },
      async (request) => {
        const { authz, version } = await versionFor(request, request.params.versionId, "set_download_access");
        const updated = await toggleVersion(request, authz, version.id, {
          column: "clientDownloadEnabled",
          value: request.body.clientDownloadEnabled,
          action: "version.download_access_changed",
        });

        return { version: toVersionWire(updated) };
      },
    );

    app.get(
      "/api/v1/workspace/videos/versions/:versionId/hls/master.m3u8",
      {
        schema: {
          params: z.object({ versionId: z.string().min(1) }),
        },
      },
      async (request, reply) => {
        const row = await versionFor(request, request.params.versionId, "view");
        const storage = requireStorage(deps.storage);

        if (!row.version.hlsMasterKey) {
          throw new ApiHttpError(
            404,
            "HLS_NOT_READY",
            "HLS preview is not ready yet.",
          );
        }

        requireDerivedFolder(row.version.hlsMasterKey, row.authz.repo.workspaceId);
        const rawMaster = await storage.getObjectText(row.version.hlsMasterKey);
        const rewritten = rewriteMasterPlaylist(
          rawMaster,
          (variantPath) =>
            `/api/v1/workspace/videos/versions/${encodeURIComponent(row.version.id)}/hls/${variantPath}`,
        );

        return reply
          .header("Content-Type", "application/vnd.apple.mpegurl")
          .send(rewritten);
      },
    );

    app.get(
      "/api/v1/workspace/videos/versions/:versionId/hls/:variantName",
      {
        schema: {
          params: z.object({
            versionId: z.string().min(1),
            variantName: z.string().regex(/^[a-zA-Z0-9._-]+\.m3u8$/),
          }),
        },
      },
      async (request, reply) => {
        const row = await versionFor(request, request.params.versionId, "view");
        const storage = requireStorage(deps.storage);
        const prefix = requireDerivedFolder(row.version.hlsMasterKey, row.authz.repo.workspaceId);
        const variantKey = `${prefix}/${request.params.variantName}`;
        const rawVariant = await storage.getObjectText(variantKey);
        const ttl = getQuantizedPresignTtl();

        const rewritten = await rewriteVariantPlaylist(rawVariant, (relPath) =>
          storage.presignGetObject(`${prefix}/${relPath}`, ttl),
        );

        return reply
          .header("Content-Type", "application/vnd.apple.mpegurl")
          .send(rewritten);
      },
    );

    app.get(
      "/api/v1/workspace/videos/versions/:versionId/sprites.vtt",
      {
        schema: {
          params: z.object({ versionId: z.string().min(1) }),
        },
      },
      async (request, reply) => {
        const row = await versionFor(request, request.params.versionId, "view");
        const storage = requireStorage(deps.storage);
        if (!row.version.vttSpriteKey) {
          throw new ApiHttpError(404, "VTT_NOT_FOUND", "Thumbnail sprites not ready.");
        }

        const prefix = requireDerivedFolder(row.version.vttSpriteKey, row.authz.repo.workspaceId);
        const rawVtt = await storage.getObjectText(row.version.vttSpriteKey);
        const ttl = getQuantizedPresignTtl();
        const rewritten = await rewriteVttSprite(rawVtt, (relPath) =>
          storage.presignGetObject(`${prefix}/${relPath}`, ttl),
        );

        return reply.header("Content-Type", "text/vtt; charset=utf-8").send(rewritten);
      },
    );

    app.post(
      "/api/v1/workspace/videos/versions/:versionId/comments",
      {
        schema: {
          params: z.object({ versionId: z.string().min(1) }),
          body: createVideoCommentSchema,
        },
      },
      async (request, reply) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo, actor } = authz;
        const ref = { kind: "version", id: request.params.versionId } as const;
        const policy = await authz.authorize(ref, "comment");
        refuseAnnotation(request.body);
        const row = await versionRow(repo, ref.id);
        const userId = actorUserId(actor)!;
        const { comment } = await createComment(repo, {
          version: row.version,
          author:
            actor.kind === "client"
              ? { kind: "client", userId }
              : {
                  kind: "staff",
                  userId,
                  mayChooseAudience: authorize(policy, ref, "comment_client").allow,
                },
          body: request.body.body,
          frame: request.body.frame,
          parentId: request.body.parentId,
          requestedAudience: request.body.visibility,
        });
        const commentId = comment.id;
        const [author] = await repo
          .select({ name: users.name })
          .from(workspaceMembers)
          .innerJoin(users, eq(users.id, workspaceMembers.userId))
          .where(eq(workspaceMembers.userId, userId))
          .limit(1);

        // The uploader and the project team need to know that feedback landed.
        const reviewerRecipients = new Set<string>();
        if (row.version.uploadedBy !== userId) {
          reviewerRecipients.add(row.version.uploadedBy);
        }
        if (row.asset.createdById && row.asset.createdById !== userId) {
          reviewerRecipients.add(row.asset.createdById);
        }
        for (const recipientId of reviewerRecipients) {
          // users is global, so read it through the asset that named this person.
          const [recipient] = await repo
            .select({ id: users.id, name: users.name, email: users.email })
            .from(deliverables)
            .innerJoin(users, eq(users.id, recipientId))
            .where(eq(deliverables.id, row.asset.id))
            .limit(1);
          if (!recipient) continue;
          await deps.notificationService?.notify({
            workspaceId: repo.workspaceId,
            userId: recipient.id,
            type: "video_comment",
            title: `${author?.name ?? "Someone"} commented on ${row.asset.name}`,
            body: request.body.body.slice(0, 140),
            linkUrl: `/projects/${encodeURIComponent(row.asset.projectId)}/videos/${encodeURIComponent(row.version.id)}`,
            recipientEmail: recipient.email,
            recipientName: recipient.name,
            dedupeKey: `video-comment:${commentId}:${recipient.id}`,
          });
        }

        if (actor.kind === "client") {
          const media = await externalMedia(authz, {
            deliverableIds: [row.asset.id],
            versionIds: [ref.id],
            withComments: true,
          });
          return reply.status(201).send({
            comment: media.comments.find((c) => c.id === commentId),
            annotation: null,
          });
        }
        return reply
          .status(201)
          .send({ comment: toCommentWire(comment, row.version), annotation: null });
      },
    );

    for (const [verb, resolved] of [["resolve", true], ["reopen", false]] as const) {
      app.post(
        `/api/v1/workspace/comments/:commentId/${verb}`,
        { schema: { params: z.object({ commentId: z.string().min(1) }) } },
        async (request) => {
          const authz = await requireRequestAuthz(deps, request);
          const id = request.params.commentId;
          await authz.authorize({ kind: "comment", id }, "resolve");
          await setCommentResolved(authz.repo, { commentId: id, resolved, audit: auditSource(request, authz) });

          // Read after the change, so a repeat answers with the current comment.
          const refs = { commentIds: [id] };
          const [policy, data] = await Promise.all([authz.load(refs), loadViewData(authz.repo, refs)]);
          const view = authz.actor.kind === "client" ? toClientView : toStaffView;
          return { comment: view.comment(policy, data, id) };
        },
      );
    }

    for (const [verb, archived] of [["archive", true], ["unarchive", false]] as const) {
      app.post(
        `/api/v1/workspace/videos/assets/:assetId/${verb}`,
        {
          schema: {
            params: z.object({ assetId: z.string().min(1) }),
            body: z.object({ expectedRowVersion: z.number().int().min(0) }),
          },
        },
        async (request) => {
          const authz = await requireRequestAuthz(deps, request);
          const { repo } = authz;
          const id = request.params.assetId;
          const policy = await authz.load({ deliverableIds: [id] });
          const decision = authorize(policy, { kind: "deliverable", id }, verb);
          // A video in the wrong state goes on to the command, which checks the
          // caller's copy first and answers with the current row (§6.6).
          if (!decision.allow && decision.reason !== "state") assertAllowed(decision);

          const [shared] = await repo
            .select({ id: versions.id })
            .from(versions)
            .where(and(eq(versions.deliverableId, id), eq(versions.isClientVisible, true), isNull(versions.deletedAt)))
            .limit(1);
          const wire = (row: typeof deliverables.$inferSelect) => ({
            ...toAssetWire(row, { isClientVisible: Boolean(shared) }),
            isArchived: row.isArchived,
            rowVersion: row.rowVersion,
          });

          const updated = await setDeliverableArchived(repo, {
            deliverableId: id,
            archived,
            expectedRowVersion: request.body.expectedRowVersion,
            project: wire,
            notFound: () => new ApiHttpError(404, "ASSET_NOT_FOUND", "Asset not found."),
            audit: auditSource(request, authz),
          });
          return { asset: wire(updated) };
        },
      );
    }

    // D6 (A8): who the deliverable's earning goes to. Owner or PM.
    app.put(
      "/api/v1/workspace/deliverables/:deliverableId/payable-editor",
      {
        schema: {
          params: z.object({ deliverableId: z.string().min(1) }),
          body: setPayableEditorSchema,
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        await authz.authorize({ kind: "deliverable", id: request.params.deliverableId }, "set_payable_editor");
        return setPayableEditor(authz.repo, {
          deliverableId: request.params.deliverableId,
          userId: request.body.userId,
          expectedRowVersion: request.body.expectedRowVersion,
          audit: auditSource(request, authz),
        });
      },
    );

    app.delete(
      "/api/v1/workspace/videos/assets/:assetId",
      {
        schema: {
          params: z.object({ assetId: z.string().min(1) }),
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const id = request.params.assetId;
        await authz.authorize({ kind: "deliverable", id }, "delete_deliverable");

        const removed = await deleteDeliverable(repo, {
          deliverableId: id,
          notFound: () => new ApiHttpError(404, "ASSET_NOT_FOUND", "Asset not found."),
          audit: auditSource(request, authz),
        });
        // Only once the rows are gone: a refused delete must keep its files.
        await deleteStoredFiles(removed);

        return { deleted: true, assetId: id };
      },
    );

    app.delete(
      "/api/v1/workspace/videos/versions/:versionId",
      {
        schema: {
          params: z.object({ versionId: z.string().min(1) }),
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const policy = await authz.authorize(
          { kind: "version", id: request.params.versionId },
          "delete_version",
        );
        const row = await versionRow(repo, request.params.versionId);

        const { assetDeleted } = await deleteVersion(repo, {
          version: row.version,
          deliverable: row.asset,
          assertLast: () =>
            authz.assert(policy, { kind: "deliverable", id: row.asset.id }, "delete_deliverable"),
          audit: auditSource(request, authz),
        });
        await deleteStoredFiles([row.version]);

        return { deleted: true, versionId: row.version.id, assetDeleted };
      },
    );
  };
}
