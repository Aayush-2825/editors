import {
  assertClientScope,
  requireActiveWritableWorkspace,
  requireWorkspaceMember,
  type AppAuth,
} from "@repo/auth";
import { actorUserId, authorize, toPerm, type ResourceAction } from "@repo/authz";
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
  gt,
  guestIdentities,
  inArray,
  isNull,
  maxOr,
  projects,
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
  canDeleteVideoAsset,
  canUploadVideoAsset,
  completeVideoUploadSchema,
  createVideoCommentSchema,
  DEFAULT_MULTIPART_CHUNK_BYTES,
  initiateVideoUploadSchema,
  presignUploadPartsSchema,
  updateVideoVisibilitySchema,
  WORKSPACE_ROLES,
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
import { assertInWorkspace } from "../lib/assert-in-workspace.js";
import { createComment } from "../commands/comments.js";
import { externalMedia } from "../lib/external-media.js";
import { moveProcessing } from "../commands/versions.js";
import { ApiHttpError, isForeignKeyViolation } from "../lib/errors.js";
import { toAssetWire, toCommentWire, toVersionWire } from "../lib/media-wire.js";
import {
  getClientIp,
  getUserAgent,
  requireAuthenticatedActor,
  resolveVerifiedTenantContext,
} from "../middleware/auth-tenant.js";
import { requireRequestAuthz } from "../middleware/authz.js";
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

/** Append-only ledger rows that keep what they paid for from being deleted (Invariant 14). */
const LEDGER_FOREIGN_KEYS = [
  "editor_ledger_entries_ws_deliverable_fk",
  "editor_ledger_entries_ws_review_request_fk",
];

function refuseLedgerDelete(error: unknown): never {
  if (isForeignKeyViolation(error, LEDGER_FOREIGN_KEYS)) {
    throw new ApiHttpError(
      409,
      "DELIVERABLE_HAS_LEDGER_ENTRIES",
      "This video has payout ledger entries, which are permanent, so it cannot be deleted.",
    );
  }
  throw error;
}

/** The ids of the deliverables a client may see: those with a version shared with them. */
const sharedDeliverableIds = (rows: { deliverableId: string; isClientVisible: boolean }[]) =>
  new Set(rows.filter((row) => row.isClientVisible).map((row) => row.deliverableId));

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

export function createVideoRoutes(deps: VideoRoutesDeps): FastifyPluginAsyncZod {
  const repository = createRepository(deps.db);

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
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireWorkspaceMember(ctx, WORKSPACE_ROLES);

        const [project] = await repo
          .select()
          .from(projects)
          .where(
            and(
              eq(projects.id, request.params.projectId),
              eq(projects.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!project) {
          throw new ApiHttpError(404, "PROJECT_NOT_FOUND", "Project not found.");
        }

        if (ctx.role === "client_reviewer") {
          assertClientScope(ctx, {
            clientId: project.clientId,
            projectId: project.id,
          });
        }

        const assets = await repo
          .select()
          .from(deliverables)
          .where(
            and(
              eq(deliverables.workspaceId, ctx.workspaceId),
              eq(deliverables.projectId, project.id),
              isNull(deliverables.deletedAt),
            ),
          )
          .orderBy(desc(deliverables.updatedAt));

        const versionRows = await repo
          .select()
          .from(versions)
          .where(
            and(
              eq(versions.workspaceId, ctx.workspaceId),
              isNull(versions.deletedAt),
              ...(ctx.role === "client_reviewer" ? [eq(versions.isClientVisible, true)] : []),
            ),
          )
          .orderBy(desc(versions.versionNumber));

        const shared = sharedDeliverableIds(versionRows);
        const versionsByAsset = new Map<string, ReturnType<typeof toVersionWire>[]>();
        for (const v of versionRows) {
          const list = versionsByAsset.get(v.deliverableId) ?? [];
          list.push(toVersionWire(v));
          versionsByAsset.set(v.deliverableId, list);
        }

        return {
          assets: assets
            .filter((asset) => ctx.role !== "client_reviewer" || shared.has(asset.id))
            .map((asset) => ({
              ...toAssetWire(asset, { isClientVisible: shared.has(asset.id) }),
              versions: versionsByAsset.get(asset.id) ?? [],
            })),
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
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireWorkspaceMember(ctx, WORKSPACE_ROLES);

        const storage = requireStorage(deps.storage);

        const [project] = await repo
          .select()
          .from(projects)
          .where(
            and(
              eq(projects.id, request.params.projectId),
              eq(projects.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!project) {
          throw new ApiHttpError(404, "PROJECT_NOT_FOUND", "Project not found.");
        }

        if (ctx.role === "client_reviewer") {
          assertClientScope(ctx, {
            clientId: project.clientId,
            projectId: project.id,
          });
        }

        const assetConditions = [
          eq(deliverables.workspaceId, ctx.workspaceId),
          eq(deliverables.projectId, project.id),
          isNull(deliverables.deletedAt),
        ];
        if (request.query.folderName) {
          assetConditions.push(eq(deliverables.folderName, request.query.folderName));
        } else if (request.query.unfiled) {
          assetConditions.push(isNull(deliverables.folderName));
        }

        const assets = await repo
          .select()
          .from(deliverables)
          .where(and(...assetConditions))
          .orderBy(asc(deliverables.name));

        if (assets.length === 0) {
          return { files: [] };
        }

        const versionRows = await repo
          .select()
          .from(versions)
          .where(
            and(
              eq(versions.workspaceId, ctx.workspaceId),
              isNull(versions.deletedAt),
              ...(ctx.role === "client_reviewer" ? [eq(versions.isClientVisible, true)] : []),
            ),
          )
          .orderBy(desc(versions.versionNumber));

        // Clients get only what is shared: hidden versions were never selected above.
        const latestByAsset = new Map<string, (typeof versionRows)[number]>();
        for (const v of versionRows) {
          if (!latestByAsset.has(v.deliverableId)) {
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

        for (const asset of assets) {
          const latest = latestByAsset.get(asset.id);
          if (!latest) continue;
          const fileName = latest.originalKey.split("/").pop() || asset.name;
          const downloadUrl = await storage.presignGetObject(
            latest.originalKey,
            900,
            fileName,
          );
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
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx);

        if (
          !canUploadVideoAsset(
            ctx.role,
            request.body.assetKind,
            ctx.isPlatformAdmin,
          )
        ) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            request.body.assetKind === "reference"
              ? "Your role cannot upload reference materials."
              : "Client reviewers cannot upload studio assets.",
          );
        }

        if (request.body.assetKind === "reference") {
          throw new ApiHttpError(
            409,
            "PROJECT_FILES_UNAVAILABLE",
            "project files return with the new upload flow in A7",
          );
        }

        const storage = requireStorage(deps.storage);
        const body = request.body;

        const [project] = await repo
          .select({ id: projects.id })
          .from(projects)
          .where(
            and(
              eq(projects.id, body.projectId),
              eq(projects.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!project) {
          throw new ApiHttpError(404, "PROJECT_NOT_FOUND", "Project not found.");
        }

        const reservation = await repo.transaction(async (tx) => {
          const [ws] = await tx
            .select({ planConfig: workspaces.planConfig })
            .from(workspaces)
            .where(eq(workspaces.id, ctx.workspaceId))
            .limit(1);

          if (!ws) {
            throw new ApiHttpError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
          }

          const [billedRow] = await tx
            .select({
              total: sumOrZero(versions.sizeBytes),
            })
            .from(versions)
            .where(eq(versions.workspaceId, ctx.workspaceId));

          const [reservedRow] = await tx
            .select({
              total: sumOrZero(uploadReservations.reservedBytes),
            })
            .from(uploadReservations)
            .where(
              and(
                eq(uploadReservations.workspaceId, ctx.workspaceId),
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
            const [existingAsset] = await tx
              .select({ id: deliverables.id })
              .from(deliverables)
              .where(
                and(
                  eq(deliverables.id, assetId),
                  eq(deliverables.workspaceId, ctx.workspaceId),
                ),
              )
              .limit(1);

            if (!existingAsset) {
              throw new ApiHttpError(
                404,
                "ASSET_NOT_FOUND",
                "Target video asset not found.",
              );
            }

            const [maxVer] = await tx
              .select({ maxV: maxOr(versions.versionNumber, 0) })
              .from(versions)
              .where(eq(versions.deliverableId, assetId));

            nextVersionNumber = (maxVer?.maxV ?? 0) + 1;
          } else {
            await assertInWorkspace(tx, "task", body.taskId);
            assetId = generateId();
            await tx.insert(deliverables).values({
              id: assetId,
              workspaceId: ctx.workspaceId,
              projectId: project.id,
              taskId: body.taskId ?? null,
              name: body.title,
              folderName: body.folderName ?? null,
              createdById: actor.userId,
            });
          }

          const versionId = generateId();
          const objectKey = buildOriginalVideoKey(
            ctx.workspaceId,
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
            workspaceId: ctx.workspaceId,
            deliverableId: assetId,
            versionNumber: nextVersionNumber,
            originalKey: objectKey,
            isClientVisible: body.isClientVisible,
            uploadedBy: actor.userId,
          });

          const reservationId = generateId();
          const [resRow] = await tx
            .insert(uploadReservations)
            .values({
              id: reservationId,
              workspaceId: ctx.workspaceId,
              deliverableId: assetId,
              versionId,
              uploadId,
              objectKey,
              reservedBytes: body.fileSizeBytes,
              status: "reserved",
              expiresAt: new Date(Date.now() + RESERVATION_TTL_MS),
              createdById: actor.userId,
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
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx);

        const storage = requireStorage(deps.storage);
        const [reservation] = await repo
          .select()
          .from(uploadReservations)
          .where(
            and(
              eq(uploadReservations.id, request.params.reservationId),
              eq(uploadReservations.workspaceId, ctx.workspaceId),
              eq(uploadReservations.status, "reserved"),
            ),
          )
          .limit(1);

        if (!reservation) {
          throw new ApiHttpError(
            404,
            "RESERVATION_NOT_FOUND",
            "Active upload reservation not found.",
          );
        }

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
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx);

        const storage = requireStorage(deps.storage);
        const [reservation] = await repo
          .select()
          .from(uploadReservations)
          .where(
            and(
              eq(uploadReservations.id, request.params.reservationId),
              eq(uploadReservations.workspaceId, ctx.workspaceId),
              eq(uploadReservations.status, "reserved"),
            ),
          )
          .limit(1);

        if (!reservation) {
          throw new ApiHttpError(
            404,
            "RESERVATION_NOT_FOUND",
            "Active upload reservation not found.",
          );
        }

        const { deliverableId, versionId } = reservation;
        if (!deliverableId || !versionId) {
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
          ctx.workspaceId,
          deliverableId,
          version.versionNumber,
        );

        const isVideoFile = /\.(mp4|mov|mkv|webm|avi|m4v|mts|m2ts)$/i.test(
          reservation.objectKey,
        );

        const completed = await repo.transaction(async (tx) => {
          await tx
            .update(uploadReservations)
            .set({
              status: "completed",
              actualBytes,
              updatedAt: new Date(),
            })
            .where(eq(uploadReservations.id, reservation.id));

          // A video waits in `processing` for the worker; anything else has nothing to encode.
          const updated = await moveProcessing(
            tx,
            version,
            isVideoFile ? ["start_processing"] : ["start_processing", "mark_ready"],
            { sizeBytes: actualBytes },
          );

          await tx
            .update(deliverables)
            .set({ updatedAt: new Date() })
            .where(eq(deliverables.id, deliverableId));

          await tx.insert(auditLogs).values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            actorUserId: actor.userId,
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
            workspaceId: ctx.workspaceId,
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
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx);

        const storage = requireStorage(deps.storage);
        const [reservation] = await repo
          .select()
          .from(uploadReservations)
          .where(
            and(
              eq(uploadReservations.id, request.params.reservationId),
              eq(uploadReservations.workspaceId, ctx.workspaceId),
              eq(uploadReservations.status, "reserved"),
            ),
          )
          .limit(1);

        if (!reservation) {
          throw new ApiHttpError(
            404,
            "RESERVATION_NOT_FOUND",
            "Active upload reservation not found.",
          );
        }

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

        const perm = (kind: "version" | "deliverable" | "comment", id: string, rowVersion?: number) =>
          toPerm(authz.allowedActions(policy, { kind, id }), rowVersion);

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
          // Review is being rebuilt; the field stays so the screen keeps its shape.
          approvals: [],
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

    // Decisions come back with review requests (§4.3, F5).
    app.post("/api/v1/workspace/videos/versions/:versionId/review", async () => {
      throw new ApiHttpError(
        410,
        "REVIEW_REBUILDING",
        "Review is being rebuilt, so approvals are not available yet.",
      );
    });

    app.delete(
      "/api/v1/workspace/videos/assets/:assetId",
      {
        schema: {
          params: z.object({ assetId: z.string().min(1) }),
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
        requireActiveWritableWorkspace(ctx);

        const [asset] = await repo
          .select()
          .from(deliverables)
          .where(
            and(
              eq(deliverables.id, request.params.assetId),
              eq(deliverables.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!asset) {
          throw new ApiHttpError(404, "ASSET_NOT_FOUND", "Asset not found.");
        }

        if (
          !canDeleteVideoAsset(
            ctx.role,
            asset.createdById,
            actor.userId,
            ctx.isPlatformAdmin,
          )
        ) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "You do not have permission to delete this asset.",
          );
        }

        const versionRows = await repo
          .select()
          .from(versions)
          .where(
            and(
              eq(versions.deliverableId, asset.id),
              eq(versions.workspaceId, ctx.workspaceId),
            ),
          );

        await repo
          .transaction(async (tx) => {
            await tx.delete(deliverables).where(eq(deliverables.id, asset.id));
            await tx.insert(auditLogs).values({
              id: generateId(),
              workspaceId: ctx.workspaceId,
              actorUserId: actor.userId,
              action: "video.asset_deleted",
              targetType: "video_asset",
              targetId: asset.id,
              ipAddress: getClientIp(request),
              userAgent: getUserAgent(request),
              metadata: { projectId: asset.projectId, title: asset.name },
            });
          })
          .catch(refuseLedgerDelete);

        // Only once the rows are gone: a refused delete must keep its files.
        await deleteStoredFiles(versionRows);

        return { deleted: true, assetId: asset.id };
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
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx);

        const [row] = await repo
          .select({
            version: versions,
            assetProjectId: deliverables.projectId,
            currentVersionId: deliverables.currentVersionId,
          })
          .from(versions)
          .innerJoin(deliverables, eq(versions.deliverableId, deliverables.id))
          .where(
            and(
              eq(versions.id, request.params.versionId),
              eq(versions.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!row) {
          throw new ApiHttpError(404, "VIDEO_NOT_FOUND", "Video version not found.");
        }

        if (
          !canDeleteVideoAsset(
            ctx.role,
            row.version.uploadedBy,
            actor.userId,
            ctx.isPlatformAdmin,
          )
        ) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "You do not have permission to delete this version.",
          );
        }

        const assetDeleted = await repo
          .transaction(async (tx) => {
            const siblings = await tx
              .select({ id: versions.id })
              .from(versions)
              .where(eq(versions.deliverableId, row.version.deliverableId));
            const isLast = siblings.length <= 1;

            if (isLast) {
              await tx.delete(deliverables).where(eq(deliverables.id, row.version.deliverableId));
            } else {
              // `current_version_id` must not point at a version that is gone.
              if (row.currentVersionId === row.version.id) {
                await tx
                  .update(deliverables)
                  .set({ currentVersionId: null, updatedAt: new Date() })
                  .where(eq(deliverables.id, row.version.deliverableId));
              }
              await tx.delete(versions).where(eq(versions.id, row.version.id));
            }

            await tx.insert(auditLogs).values({
              id: generateId(),
              workspaceId: ctx.workspaceId,
              actorUserId: actor.userId,
              action: "video.version_deleted",
              targetType: "video_version",
              targetId: row.version.id,
              ipAddress: getClientIp(request),
              userAgent: getUserAgent(request),
              metadata: {
                projectId: row.assetProjectId,
                assetId: row.version.deliverableId,
                assetDeleted: isLast,
              },
            });
            return isLast;
          })
          .catch(refuseLedgerDelete);

        await deleteStoredFiles([row.version]);

        return {
          deleted: true,
          versionId: row.version.id,
          assetDeleted,
        };
      },
    );
  };
}
