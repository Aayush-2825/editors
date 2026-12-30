import type { AppAuth } from "@repo/auth";
import {
  actorUserId,
  authorize,
  clientDeliverableCondition,
  domainActorFor,
  loadViewData,
  outsideCommentCondition,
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
  comments,
  commentMentionList,
  count,
  deliverables,
  desc,
  eq,
  hasVersion,
  inArray,
  isNull,
  keyset,
  users,
  versions,
  videoAnnotations,
  workspaceMembers,
  type Database,
  type ScopedRepository,
} from "@repo/db";
import {
  changeCommentAudienceSchema,
  discussCommentSchema,
  createVideoCommentSchema,
  setPayableEditorSchema,
  updateDownloadAccessSchema,
  updateVideoVisibilitySchema,
  videoListQuerySchema,
  commentPageQuerySchema,
  type FolderCounts,
  FRAME_DRAWING_BYTES,
  frameDrawingSchema,
  jsonbTextBytes,
  timestampMsForFrame,
  type DrawingShape,
} from "@repo/shared";
import {
  getQuantizedPresignTtl,
  type StorageClient,
} from "@repo/storage";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { changeCommentAudience, createComment, refuseAnnotation, setCommentResolved } from "../commands/comments.js";
import { reviews } from "../commands/reviews.js";
import { deliver } from "../commands/deliver.js";
import { deleteDeliverable, deleteVersion, setDeliverableArchived, setVersionSwitch } from "../commands/deliverables.js";
import { setPayableEditor } from "../commands/payable-editor.js";
import { derivedKeyOrNull, ownObjectKeyOrNull, requireDerivedFolder, requireOwnObjectKey } from "../lib/derived-keys.js";
import { externalMedia } from "../lib/external-media.js";
import { outsideDocument, outsideScriptComments } from "../lib/outside-scripts.js";
import { outsideCanvasNote } from "./canvas.js";
import { ApiHttpError } from "../lib/errors.js";
import { auditDownloads, originalTtl } from "../lib/original-downloads.js";
import { toAssetWire, toCommentWire, toVersionCommentWire, toVersionWire } from "../lib/media-wire.js";
import { getClientIp, getUserAgent } from "../middleware/auth-tenant.js";
import { assertAllowed, requireRequestAuthz, type RequestAuthz } from "../middleware/authz.js";
import {
  readManifest,
  rewriteMasterPlaylist,
  rewriteVariantPlaylist,
  rewriteVttSprite,
} from "../services/hls-rewriter.js";
import type { VideoQueueHandle } from "../services/video-queue.js";
import { mentionCandidates, mentionsBy, shownMentions, withMentions } from "../commands/mentions.js";
import { mentionCandidatesQuerySchema } from "@repo/shared";
import type { MentionAuthor } from "@repo/authz";

export interface VideoRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  storage?: StorageClient;
  videoQueue?: VideoQueueHandle;
  /** Keeps the text of playlists; without it they are read from storage each time. */
  redis?: Redis;
}

/** Playlists hold signed addresses: whoever loses the version must not find them in a cache. */
const NO_STORE = "private, no-store";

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

/** The drawing a team member's comment carries: judged here, as the body schema leaves it unread. */
function drawnOn({ annotation, frame, parentId }: { annotation?: unknown; frame?: number | null; parentId?: string | null }): DrawingShape[] | null {
  if (annotation === undefined) return null;
  const parsed = frameDrawingSchema.safeParse(annotation);
  if (!parsed.success) throw new ApiHttpError(400, "VALIDATION_ERROR", "Request validation failed.");
  if (typeof frame !== "number" || parentId) throw new ApiHttpError(422, "ANNOTATION_NEEDS_FRAME", "A drawing is made on a frame, by the first comment of a thread.");
  if (jsonbTextBytes(parsed.data) > FRAME_DRAWING_BYTES) throw new ApiHttpError(422, "ANNOTATION_TOO_LARGE", "That drawing is too large.");
  return parsed.data;
}

/** The shape of the picture drawn on, 16:9 until the file is probed, and the frame's time in it. */
function pictureOf({ width, height, fpsNum, fpsDen }: { width: number | null; height: number | null; fpsNum: number | null; fpsDen: number | null }, frame: number) {
  const common = (a: number, b: number): number => (b === 0 ? a : common(b, a % b));
  const unit = width && height ? common(width, height) : 0;
  return {
    aspectRatio: width && height ? `${width / unit}:${height / unit}` : "16:9",
    timestampMs: fpsNum && fpsDen ? timestampMsForFrame(frame, { num: fpsNum, den: fpsDen }) : 0,
  };
}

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

  const versionedWire = (row: typeof versions.$inferSelect) => ({ ...toVersionWire(row), rowVersion: row.rowVersion });

  /** Read after a change, so a repeat answers with the current comment. */
  async function commentNow(authz: RequestAuthz, id: string) {
    const refs = { commentIds: [id] };
    const [policy, data] = await Promise.all([authz.load(refs), loadViewData(authz.repo, refs)]);
    const scriptVersionId = data.comments.get(id)?.scriptVersionId;
    const publicationId = policy.comments.get(id)?.canvasPublicationId;
    if (authz.actor.kind === "client" && publicationId) return outsideCanvasNote(authz, publicationId, id);
    if (authz.actor.kind === "client" && scriptVersionId) return (await outsideScriptComments(authz, [id], await outsideDocument(authz, scriptVersionId)))[0] ?? null;
    return (authz.actor.kind === "client" ? toClientView : toStaffView).comment(policy, data, id);
  }

  /** The row of a video as the studio sees it after a command on it. */
  async function assetWireOf(repo: ScopedRepository, id: string) {
    const [shared] = await repo
      .select({ id: versions.id })
      .from(versions)
      .where(and(eq(versions.deliverableId, id), eq(versions.isClientVisible, true), isNull(versions.deletedAt)))
      .limit(1);
    return (row: typeof deliverables.$inferSelect) => ({
      ...toAssetWire(row, { isClientVisible: Boolean(shared) }),
      isArchived: row.isArchived,
      rowVersion: row.rowVersion,
    });
  }

  /** Flips one client-facing switch of a version the caller may flip. */
  async function flip(
    request: FastifyRequest,
    action: "set_client_visible" | "set_download_access",
    input: Pick<Parameters<typeof setVersionSwitch>[1], "versionId" | "column" | "value" | "expectedRowVersion">,
  ) {
    const { authz } = await versionFor(request, input.versionId, action);
    const updated = await setVersionSwitch(authz.repo, { ...input, project: versionedWire, audit: auditSource(request, authz) });
    return { version: versionedWire(updated) };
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
        const handed: (typeof media.versions)[number][] = [];

        for (const asset of [...media.assets].sort((a, b) => a.name.localeCompare(b.name))) {
          const latest = latestByAsset.get(asset.id);
          if (!latest) continue;
          if (!authorize(media.policy, { kind: "version", id: latest.id }, "download").allow) continue;
          // A stored key that leaves this workspace is left out, never signed.
          const originalKey = ownObjectKeyOrNull(latest.originalKey, authz.repo.workspaceId);
          if (!originalKey) continue;
          const fileName = latest.originalFileName ?? (originalKey.split("/").pop() || asset.name);
          const downloadUrl = await storage.presignGetObject(originalKey, originalTtl(authz.actor), fileName);
          handed.push(latest);
          files.push({
            assetId: asset.id,
            versionId: latest.id,
            title: asset.name,
            fileName,
            downloadUrl,
          });
        }

        await auditDownloads(authz.repo, authz.actor, auditSource(request, authz), "folder", handed);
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
      async (request) =>
        flip(request, "set_client_visible", {
          versionId: request.params.versionId,
          column: "isClientVisible",
          value: request.body.isClientVisible,
          expectedRowVersion: request.body.expectedRowVersion,
        }),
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
              opens: [ref.id],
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

        // A drawing goes with its comment: deleted with it, though the row stays. Without a comment there is nobody to say who may read it.
        const annotations = (
          await repo
            .select({ annotation: videoAnnotations })
            .from(videoAnnotations)
            .innerJoin(comments, eq(comments.id, videoAnnotations.commentId))
            .where(and(eq(videoAnnotations.versionId, row.version.id), isNull(comments.deletedAt)))
            .orderBy(asc(videoAnnotations.timestampMs))
        ).map((drawn) => drawn.annotation);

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
        const reading = await authz.authorize(ref, "view");

        const keys = keyset({
          list: "comments",
          filters: { versionId: ref.id },
          sortBy: comments.createdAt,
          id: comments.id,
          direction: "asc",
          ...request.query,
        });
        const rows = await repo
          .select({ comment: comments, authorName: users.name, mentioned: commentMentionList(), cursorKey: keys.key })
          .from(comments)
          .leftJoin(users, eq(comments.authorUserId, users.id))
          .where(
            and(
              eq(comments.versionId, ref.id),
              // Clients read client notes only (a deleted one stays, emptied); staff see no deleted ones.
              actor.kind === "client" ? and(eq(comments.audience, "client"), outsideCommentCondition(reading, ref)) : isNull(comments.deletedAt),
              keys.after,
            ),
          )
          .orderBy(...keys.orderBy)
          .limit(keys.fetch);
        const { items, nextCursor } = keys.page(rows, (row) => row.comment.id);
        const commentIds = items.map((row) => row.comment.id);

        if (actor.kind === "client") {
          const media = await externalMedia(authz, { deliverableIds: [], versionIds: [], commentIds, opens: [ref.id] });
          return { comments: media.comments, nextCursor };
        }

        const row = await versionRow(repo, ref.id);
        const policy = await authz.load({ commentIds });
        const may = (id: string) => authorize(policy, { kind: "comment", id }, "view").allow;
        return {
          comments: items
            .filter(({ comment }) => may(comment.id))
            .map(({ comment, authorName, mentioned }) => ({
              ...withMentions(toCommentWire(comment, row.version), shownMentions(mentioned)),
              authorName,
              authorDisplayName: authorName ?? comment.guestName ?? "Reviewer",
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
          originalTtl(row.authz.actor),
          origName,
        );
        await auditDownloads(row.authz.repo, row.authz.actor, auditSource(request, row.authz), "version", [row.version]);
        return { downloadUrl };
      },
    );

    app.patch(
      "/api/v1/workspace/videos/versions/:versionId/download-access",
      {
        schema: {
          params: z.object({ versionId: z.string().min(1) }),
          body: updateDownloadAccessSchema,
        },
      },
      async (request) =>
        flip(request, "set_download_access", {
          versionId: request.params.versionId,
          column: "clientDownloadEnabled",
          value: request.body.clientDownloadEnabled,
          expectedRowVersion: request.body.expectedRowVersion,
        }),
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
        const rawMaster = await readManifest(storage, row.version.hlsMasterKey, deps.redis);
        const rewritten = rewriteMasterPlaylist(
          rawMaster,
          (variantPath) =>
            `/api/v1/workspace/videos/versions/${encodeURIComponent(row.version.id)}/hls/${variantPath}`,
        );

        return reply
          .header("Content-Type", "application/vnd.apple.mpegurl")
          .header("Cache-Control", NO_STORE)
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
        const rawVariant = await readManifest(storage, variantKey, deps.redis);
        const ttl = getQuantizedPresignTtl();

        const rewritten = await rewriteVariantPlaylist(rawVariant, (relPath) =>
          storage.presignGetObject(`${prefix}/${relPath}`, ttl),
        );

        return reply
          .header("Content-Type", "application/vnd.apple.mpegurl")
          .header("Cache-Control", NO_STORE)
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
        const rawVtt = await readManifest(storage, row.version.vttSpriteKey, deps.redis);
        const ttl = getQuantizedPresignTtl();
        const rewritten = await rewriteVttSprite(rawVtt, (relPath) =>
          storage.presignGetObject(`${prefix}/${relPath}`, ttl),
        );

        return reply.header("Content-Type", "text/vtt; charset=utf-8").header("Cache-Control", NO_STORE).send(rewritten);
      },
    );

    app.get(
      "/api/v1/workspace/videos/versions/:versionId/mention-candidates",
      { schema: { params: z.object({ versionId: z.string().min(1) }), querystring: mentionCandidatesQuerySchema } },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const ref = { kind: "version", id: request.params.versionId } as const;
        await authz.authorize(ref, "comment");
        return mentionCandidates(authz.repo, authz.actor as MentionAuthor, ref, request.query);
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
        if (actor.kind !== "member") refuseAnnotation(request.body);
        const elements = drawnOn(request.body);
        const row = await versionRow(repo, ref.id);
        const userId = actorUserId(actor)!;
        const { comment, mentions, annotation } = await createComment(repo, {
          subject: { kind: "version", id: ref.id, durationFrames: row.version.durationFrames },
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
          mentions: mentionsBy(authz, request.body.mentions),
          ...(elements ? { drawing: { elements, ...pictureOf(row.version, request.body.frame!) } } : {}),
        });
        const commentId = comment.id;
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
          .send({
            comment: withMentions(toCommentWire(comment, row.version), mentions),
            annotation: annotation && { id: annotation.id, frame: annotation.frameNumber, aspectRatio: annotation.aspectRatio, elements: annotation.elements },
          });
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

          return { comment: await commentNow(authz, id) };
        },
      );
    }

    app.patch(
      "/api/v1/workspace/comments/:commentId/audience",
      {
        schema: {
          params: z.object({ commentId: z.string().min(1) }),
          body: changeCommentAudienceSchema,
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const id = request.params.commentId;
        await authz.authorize({ kind: "comment", id }, "change_audience");
        const { audience, replyIds = [] } = request.body;
        await changeCommentAudience(authz.repo, { commentId: id, audience, replyIds, audit: auditSource(request, authz), by: authz.actor as MentionAuthor });
        return { comment: await commentNow(authz, id) };
      },
    );

    // "Discuss with team": an internal thread about a note the client reads. The team's only.
    app.post(
      "/api/v1/workspace/comments/:commentId/discuss",
      { schema: { params: z.object({ commentId: z.string().min(1) }), body: discussCommentSchema } },
      async (request, reply) => {
        const authz = await requireRequestAuthz(deps, request);
        const id = request.params.commentId;
        await authz.authorize({ kind: "comment", id }, "view");
        const [note] = await authz.repo
          .select({ versionId: comments.versionId, scriptId: comments.scriptId, scriptVersionId: comments.scriptVersionId })
          .from(comments)
          .where(eq(comments.id, id))
          .limit(1);
        const subject = note?.versionId
          ? ({ kind: "version", id: note.versionId } as const)
          : note?.scriptVersionId
            ? ({ kind: "script_version", id: note.scriptVersionId, scriptId: note.scriptId!, blockId: null } as const)
            : null;
        // A comment on a task or beside a draft was never the client's.
        if (!subject) throw new ApiHttpError(409, "NOT_CLIENT_COMMENT", "Only a note the client can read has a team thread.");
        await authz.authorize({ kind: subject.kind, id: subject.id }, "comment_internal");
        const userId = actorUserId(authz.actor)!;
        const { comment, mentions } = await createComment(authz.repo, {
          ...(subject.kind === "version" ? { subject, frame: null } : { subject }),
          author: { kind: "staff", userId, mayChooseAudience: false },
          body: request.body.body,
          about: id,
          mentions: mentionsBy(authz, request.body.mentions),
        });
        const wire = comment.versionId
          ? toCommentWire(comment, await versionRow(authz.repo, comment.versionId).then((row) => row.version))
          : toVersionCommentWire(comment, authz.signedIn!.user.name);
        return reply.status(201).send({ comment: withMentions(wire, mentions) });
      },
    );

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

          const wire = await assetWireOf(repo, id);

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

    app.post(
      "/api/v1/workspace/deliverables/:deliverableId/deliver",
      {
        schema: {
          params: z.object({ deliverableId: z.string().min(1) }),
          body: z.object({ expectedRowVersion: z.number().int().min(0) }),
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const id = request.params.deliverableId;
        const policy = await authz.load({ deliverableIds: [id] });
        const decision = authorize(policy, { kind: "deliverable", id }, "deliver");
        // As archive: a wrong state is the command's to answer, after the caller's copy (§6.6).
        if (!decision.allow && decision.reason !== "state") assertAllowed(decision);
        const asset = await assetWireOf(authz.repo, id);
        const wire = (row: typeof deliverables.$inferSelect) => ({ ...asset(row), deliveredAt: row.deliveredAt?.toISOString() ?? null });
        const { deliverable, task } = await deliver(authz.repo, {
          deliverableId: id,
          expectedRowVersion: request.body.expectedRowVersion,
          project: wire,
          notFound: () => new ApiHttpError(404, "ASSET_NOT_FOUND", "Asset not found."),
          actor: domainActorFor(authz.actor)!,
          workspaceStatus: policy.workspace.status,
          audit: auditSource(request, authz),
        });
        return { asset: wire(deliverable), task };
      },
    );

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

        // The files stay until the worker purges the row (HUB-PLAN §2.2).
        await deleteDeliverable(repo, {
          deliverableId: id,
          notFound: () => new ApiHttpError(404, "ASSET_NOT_FOUND", "Asset not found."),
          audit: auditSource(request, authz),
        });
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

        return { deleted: true, versionId: row.version.id, assetDeleted };
      },
    );
  };
}
