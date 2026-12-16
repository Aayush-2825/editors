import type { AppAuth } from "@repo/auth";
import {
  actorUserId,
  authorize,
  toPerm,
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
  deliverables,
  desc,
  eq,
  generateId,
  gt,
  guestIdentities,
  inArray,
  isNull,
  maxOr,
  sumOrZero,
  uploadReservations,
  users,
  versions,
  videoAnnotations,
  workspaceMembers,
  workspaces,
  type Database,
  type ScopedRepository,
} from "@repo/db";
import {
  completeVideoUploadSchema,
  createVideoCommentSchema,
  DEFAULT_MULTIPART_CHUNK_BYTES,
  initiateVideoUploadSchema,
  presignUploadPartsSchema,
  updateVideoVisibilitySchema,
} from "@repo/shared";
import {
  buildOriginalVideoKey,
  buildPreviewPrefix,
  getQuantizedPresignTtl,
  type StorageClient,
} from "@repo/storage";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { createComment } from "../commands/comments.js";
import { markVersionReadyIn } from "@repo/commands";
import { reviews } from "../commands/reviews.js";
import { archiveDeliverable, deleteDeliverable, deleteVersion, payableEditorFor } from "../commands/deliverables.js";
import { externalMedia } from "../lib/external-media.js";
import { moveProcessing } from "../commands/versions.js";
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

const RESERVATION_TTL_MS = 24 * 60 * 60 * 1000;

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

  /** A reserved upload and the context that decides who may continue it. */
  async function reservationFor(request: FastifyRequest, reservationId: string) {
    const authz = await requireRequestAuthz(deps, request);
    const [reservation] = await authz.repo
      .select()
      .from(uploadReservations)
      .where(and(eq(uploadReservations.id, reservationId), eq(uploadReservations.status, "reserved")))
      .limit(1);
    const deliverableId = reservation?.deliverableId;
    if (!reservation || !deliverableId) {
      throw new ApiHttpError(404, "RESERVATION_NOT_FOUND", "Active upload reservation not found.");
    }
    const policy = await authz.load({ deliverableIds: [deliverableId] });
    const ref = { kind: "deliverable", id: deliverableId } as const;
    // Someone else's upload is not another uploader's to continue or cancel.
    if (reservation.createdById !== actorUserId(authz.actor)) authz.assert(policy, ref, "manage_upload");
    return { authz, reservation, deliverableId, policy, ref };
  }

  async function deleteStoredFiles(rows: (typeof versions.$inferSelect)[]) {
    const keys = rows
      .flatMap((v) => [v.originalKey, v.hlsMasterKey, v.posterKey, v.vttSpriteKey])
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
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { projectId } = request.params;
        const media = await projectMedia(authz, projectId);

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
          const fileName = latest.originalKey.split("/").pop() || asset.name;
          const downloadUrl = await storage.presignGetObject(latest.originalKey, 900, fileName);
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

    app.post(
      "/api/v1/workspace/videos/upload/initiate",
      {
        schema: {
          body: initiateVideoUploadSchema,
        },
      },
      async (request, reply) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const workspaceId = repo.workspaceId;
        const userId = actorUserId(authz.actor)!;
        const body = request.body;

        // A new version needs the deliverable; a new deliverable needs the project.
        const ref: ResourceRef = body.assetId
          ? { kind: "deliverable", id: body.assetId }
          : { kind: "project", id: body.projectId };
        const taskId = body.assetId ? null : (body.taskId ?? null);
        const policy = await authz.load({
          projectIds: [body.projectId],
          deliverableIds: body.assetId ? [body.assetId] : [],
          taskIds: taskId ? [taskId] : [],
        });
        authz.assert(policy, ref, "upload");
        if (body.assetId && policy.deliverables.get(body.assetId)?.projectId !== body.projectId) {
          throw new ApiHttpError(404, "ASSET_NOT_FOUND", "Target video asset not found.");
        }
        if (taskId && policy.tasks.get(taskId)?.projectId !== body.projectId) {
          throw new ApiHttpError(404, "TASK_NOT_FOUND", "Task not found.");
        }
        // Sharing at upload time is a visibility change (§5.5 #2): others' requests are ignored.
        const isClientVisible =
          body.isClientVisible && authorize(policy, ref, "upload_client_visible").allow;

        if (body.assetKind === "reference") {
          throw new ApiHttpError(
            409,
            "PROJECT_FILES_UNAVAILABLE",
            "project files return with the new upload flow in A7",
          );
        }

        const storage = requireStorage(deps.storage);

        const reservation = await repo.transaction(async (tx) => {
          const [ws] = await tx
            .select({ planConfig: workspaces.planConfig })
            .from(workspaces)
            .where(eq(workspaces.id, workspaceId))
            .limit(1);

          if (!ws) {
            throw new ApiHttpError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
          }

          const [billedRow] = await tx
            .select({
              total: sumOrZero(versions.sizeBytes),
            })
            .from(versions)
            .where(eq(versions.workspaceId, workspaceId));

          const [reservedRow] = await tx
            .select({
              total: sumOrZero(uploadReservations.reservedBytes),
            })
            .from(uploadReservations)
            .where(
              and(
                eq(uploadReservations.workspaceId, workspaceId),
                eq(uploadReservations.status, "reserved"),
                gt(uploadReservations.expiresAt, new Date()),
              ),
            );

          const usedBytes =
            Number(billedRow?.total ?? 0) + Number(reservedRow?.total ?? 0);
          const hardCap = Math.floor(
            ws.planConfig.storageQuotaBytes *
              (1 + ws.planConfig.burstPercent / 100),
          );

          if (
            !ws.planConfig.overageEnabled &&
            usedBytes + body.fileSizeBytes > hardCap
          ) {
            throw new ApiHttpError(
              413,
              "QUOTA_EXCEEDED",
              "Workspace storage burst limit reached. Free space or enable overage billing.",
            );
          }

          let assetId = body.assetId;
          let nextVersionNumber = 1;

          if (assetId) {
            // One initiate at a time per deliverable, so version numbers are unique.
            await tx.select({ id: deliverables.id }).from(deliverables).where(eq(deliverables.id, assetId)).limit(1).for("update");
            const [maxVer] = await tx
              .select({ maxV: maxOr(versions.versionNumber, 0) })
              .from(versions)
              .where(eq(versions.deliverableId, assetId));

            nextVersionNumber = (maxVer?.maxV ?? 0) + 1;
          } else {
            assetId = generateId();
            await tx.insert(deliverables).values({
              id: assetId,
              workspaceId: workspaceId,
              projectId: body.projectId,
              taskId,
              name: body.title,
              folderName: body.folderName ?? null,
              createdById: userId,
              payableEditorId: await payableEditorFor(tx, {
                assigneeId: taskId ? (policy.tasks.get(taskId)?.assigneeId ?? null) : null,
                uploaderId: userId,
              }),
            });
          }

          const versionId = generateId();
          const objectKey = buildOriginalVideoKey(
            workspaceId,
            assetId,
            nextVersionNumber,
            body.fileName,
          );
          let uploadId: string;
          try {
            const created = await storage.createMultipartUpload(
              objectKey,
              body.contentType,
            );
            uploadId = created.uploadId;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            throw new ApiHttpError(
              503,
              "STORAGE_UNAVAILABLE",
              `Object storage is unreachable (${msg}). Start MinIO or verify S3_ENDPOINT.`,
            );
          }

          await tx.insert(versions).values({
            id: versionId,
            workspaceId: workspaceId,
            deliverableId: assetId,
            versionNumber: nextVersionNumber,
            originalKey: objectKey,
            isClientVisible,
            uploadedBy: userId,
          });

          const reservationId = generateId();
          const [resRow] = await tx
            .insert(uploadReservations)
            .values({
              id: reservationId,
              workspaceId: workspaceId,
              deliverableId: assetId,
              versionId,
              uploadId,
              objectKey,
              reservedBytes: body.fileSizeBytes,
              status: "reserved",
              expiresAt: new Date(Date.now() + RESERVATION_TTL_MS),
              createdById: userId,
            })
            .returning();

          return {
            reservation: resRow!,
            assetId,
            versionId,
            versionNumber: nextVersionNumber,
          };
        });

        const totalParts = Math.max(
          1,
          Math.ceil(body.fileSizeBytes / DEFAULT_MULTIPART_CHUNK_BYTES),
        );

        return reply.status(201).send({
          reservationId: reservation.reservation.id,
          assetId: reservation.assetId,
          versionId: reservation.versionId,
          versionNumber: reservation.versionNumber,
          uploadId: reservation.reservation.uploadId,
          objectKey: reservation.reservation.objectKey,
          chunkSizeBytes: DEFAULT_MULTIPART_CHUNK_BYTES,
          totalParts,
        });
      },
    );

    app.post(
      "/api/v1/workspace/videos/upload/:reservationId/parts",
      {
        schema: {
          params: z.object({ reservationId: z.string().min(1) }),
          body: presignUploadPartsSchema,
        },
      },
      async (request) => {
        const { authz, reservation, policy, ref } = await reservationFor(
          request,
          request.params.reservationId,
        );
        authz.assert(policy, ref, "upload");
        const storage = requireStorage(deps.storage);

        const urls = await Promise.all(
          request.body.partNumbers.map(async (partNumber) => ({
            partNumber,
            url: await storage.presignUploadPart(
              reservation.objectKey,
              reservation.uploadId,
              partNumber,
              900,
            ),
          })),
        );

        return { parts: urls };
      },
    );

    app.post(
      "/api/v1/workspace/videos/upload/:reservationId/complete",
      {
        schema: {
          params: z.object({ reservationId: z.string().min(1) }),
          body: completeVideoUploadSchema,
        },
      },
      async (request) => {
        const { authz, reservation, deliverableId, policy, ref } = await reservationFor(
          request,
          request.params.reservationId,
        );
        authz.assert(policy, ref, "upload");
        const { repo } = authz;
        const workspaceId = repo.workspaceId;
        const storage = requireStorage(deps.storage);

        const { versionId } = reservation;
        if (!versionId) {
          throw new ApiHttpError(404, "RESERVATION_NOT_FOUND", "Active upload reservation not found.");
        }

        await storage.completeMultipartUpload(
          reservation.objectKey,
          reservation.uploadId,
          request.body.parts,
        );

        const head = await storage.headObject(reservation.objectKey);
        const actualBytes =
          head.contentLength > 0 ? head.contentLength : reservation.reservedBytes;

        const [version] = await repo
          .select()
          .from(versions)
          .where(eq(versions.id, versionId))
          .limit(1);
        if (!version) {
          throw new ApiHttpError(404, "VIDEO_NOT_FOUND", "Video version not found.");
        }

        const previewPrefix = buildPreviewPrefix(
          workspaceId,
          deliverableId,
          version.versionNumber,
        );

        const isVideoFile = /\.(mp4|mov|mkv|webm|avi|m4v|mts|m2ts)$/i.test(
          reservation.objectKey,
        );

        const completed = await repo.transaction(async (tx) => {
          // Deliverable first, as every review command does, before any version row.
          await tx.select({ id: deliverables.id }).from(deliverables).where(eq(deliverables.id, deliverableId)).limit(1).for("update");
          await tx
            .update(uploadReservations)
            .set({
              status: "completed",
              actualBytes,
              updatedAt: new Date(),
            })
            .where(eq(uploadReservations.id, reservation.id));

          // A video waits in `processing` for the worker; anything else has nothing to
          // encode, so it is ready now, with D7 (supersede, current version) in this transaction.
          const processing = await moveProcessing(tx, version, ["start_processing"], {
            sizeBytes: actualBytes,
          });
          if (!isVideoFile) await markVersionReadyIn(tx, { versionId });
          const updated = { ...processing, processingStatus: isVideoFile ? processing.processingStatus : "ready" };

          await tx
            .update(deliverables)
            .set({ updatedAt: new Date() })
            .where(eq(deliverables.id, deliverableId));

          await tx.insert(auditLogs).values({
            id: generateId(),
            workspaceId: workspaceId,
            actorUserId: actorUserId(authz.actor),
            action: "video.uploaded",
            targetType: "video_version",
            targetId: versionId,
            ipAddress: getClientIp(request),
            userAgent: getUserAgent(request),
            metadata: {
              assetId: deliverableId,
              actualBytes,
            },
          });

          return updated;
        });

        if (isVideoFile) {
          await deps.videoQueue?.enqueueTranscode({
            workspaceId: workspaceId,
            assetId: deliverableId,
            versionId,
            originalObjectKey: reservation.objectKey,
            previewPrefix,
          });
        }

        return {
          completed: true,
          assetId: deliverableId,
          versionId,
          actualBytes,
          transcodeStatus: completed.processingStatus,
        };
      },
    );

    app.post(
      "/api/v1/workspace/videos/upload/:reservationId/abort",
      {
        schema: {
          params: z.object({ reservationId: z.string().min(1) }),
        },
      },
      async (request) => {
        const { authz, reservation, policy, ref } = await reservationFor(
          request,
          request.params.reservationId,
        );
        // Aborting only cleans up, so a delivery or archive since the start must not strand it.
        const decision = authorize(policy, ref, "upload");
        if (!decision.allow && decision.reason !== "state") assertAllowed(decision);
        const { repo } = authz;
        const storage = requireStorage(deps.storage);

        await storage.abortMultipartUpload(
          reservation.objectKey,
          reservation.uploadId,
        );

        await repo.transaction(async (tx) => {
          await tx
            .update(uploadReservations)
            .set({ status: "aborted", updatedAt: new Date() })
            .where(eq(uploadReservations.id, reservation.id));

          if (!reservation.versionId) return;
          const [version] = await tx
            .select()
            .from(versions)
            .where(eq(versions.id, reservation.versionId))
            .limit(1);
          if (version?.processingStatus === "uploading") {
            await moveProcessing(tx, version, ["start_processing", "mark_failed"], {
              transcodeError: "Upload aborted",
            });
          }
        });

        return { aborted: true, reservationId: reservation.id };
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
        const [updated] = await authz.repo
          .update(versions)
          .set({
            isClientVisible: request.body.isClientVisible,
            updatedAt: new Date(),
          })
          .where(eq(versions.id, version.id))
          .returning();

        return { version: toVersionWire(updated!) };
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
        const policy = await authz.load({ versionIds: [ref.id], commentVersionIds: [ref.id] });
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
              withComments: true,
            },
            deps.storage,
          );
          return {
            deliverable: media.deliverables[0]!,
            version: media.versions.find((v) => v.id === ref.id)!,
            versions: media.versions,
            comments: media.comments.filter((comment) => comment.versionId === ref.id),
          };
        }

        const commentRows = await repo
          .select({ comment: comments, authorName: users.name })
          .from(comments)
          .leftJoin(users, eq(comments.authorUserId, users.id))
          .where(and(eq(comments.versionId, row.version.id), isNull(comments.deletedAt)))
          .orderBy(asc(comments.frame), asc(comments.createdAt));

        const guestIds = commentRows.flatMap((c) => c.comment.guestIdentityId ?? []);
        const guests =
          guestIds.length > 0
            ? await repo
                .select({ id: guestIdentities.id, name: guestIdentities.displayName })
                .from(guestIdentities)
                .where(inArray(guestIdentities.id, guestIds))
            : [];
        const guestNames = new Map(guests.map((g) => [g.id, g.name]));

        const annotations = await repo
          .select()
          .from(videoAnnotations)
          .where(eq(videoAnnotations.versionId, row.version.id))
          .orderBy(asc(videoAnnotations.timestampMs));

        const posterUrl =
          row.version.posterKey && deps.storage
            ? await deps.storage.presignGetObject(
                row.version.posterKey,
                getQuantizedPresignTtl(),
              )
            : null;

        const perm = (kind: "version" | "deliverable" | "comment" | "review_request", id: string, rowVersion?: number) =>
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
            _perm: perm("deliverable", row.asset.id, row.asset.rowVersion),
          },
          version: {
            ...toVersionWire(row.version),
            _perm: perm("version", row.version.id, row.version.rowVersion),
          },
          versions: allVersions.map(toVersionWire),
          posterUrl,
          comments: commentRows.map(({ comment, authorName }) => {
            const guestName = comment.guestIdentityId
              ? (guestNames.get(comment.guestIdentityId) ?? null)
              : null;
            return {
              ...toCommentWire(comment, row.version, guestName),
              authorName,
              authorDisplayName: authorName ?? guestName ?? "Reviewer",
              _perm: perm("comment", comment.id),
            };
          }),
          annotations,
          openRequest,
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
        const origName =
          row.version.originalKey.split("/").pop() ??
          `${row.asset.name}-v${row.version.versionNumber}.mp4`;
        const downloadUrl = await storage.presignGetObject(
          row.version.originalKey,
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
        const [updated] = await authz.repo
          .update(versions)
          .set({ clientDownloadEnabled: request.body.clientDownloadEnabled })
          .where(eq(versions.id, version.id))
          .returning();

        return { version: toVersionWire(updated!) };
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
        const prefix = buildPreviewPrefix(
          row.authz.repo.workspaceId,
          row.asset.id,
          row.version.versionNumber,
        );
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

        const prefix = buildPreviewPrefix(
          row.authz.repo.workspaceId,
          row.asset.id,
          row.version.versionNumber,
        );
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
        const row = await versionRow(repo, ref.id);
        const userId = actorUserId(actor)!;
        const { comment, annotation } = await createComment(repo, {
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
          timestampMs: request.body.timestampMs,
          frameNumber: request.body.frameNumber,
          parentId: request.body.parentId,
          requestedAudience: request.body.visibility,
          annotation: request.body.annotation,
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
          .send({ comment: toCommentWire(comment, row.version), annotation });
      },
    );

    app.post(
      "/api/v1/workspace/videos/assets/:assetId/archive",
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
        await authz.authorize({ kind: "deliverable", id }, "archive");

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

        const archived = await archiveDeliverable(repo, {
          deliverableId: id,
          expectedRowVersion: request.body.expectedRowVersion,
          project: wire,
          notFound: () => new ApiHttpError(404, "ASSET_NOT_FOUND", "Asset not found."),
          audit: auditSource(request, authz),
        });
        return { asset: wire(archived) };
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

        const [asset] = await repo.select().from(deliverables).where(eq(deliverables.id, id)).limit(1);
        if (!asset) {
          throw new ApiHttpError(404, "ASSET_NOT_FOUND", "Asset not found.");
        }
        const versionRows = await repo.select().from(versions).where(eq(versions.deliverableId, id));

        await deleteDeliverable(repo, { deliverable: asset, audit: auditSource(request, authz) });
        // Only once the rows are gone: a refused delete must keep its files.
        await deleteStoredFiles(versionRows);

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
