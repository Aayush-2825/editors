import {
  assertClientScope,
  requireActiveWritableWorkspace,
  requireWorkspaceMember,
  type AppAuth,
} from "@repo/auth";
import {
  and,
  asc,
  auditLogs,
  desc,
  eq,
  createRepository,
  generateId,
  gt,
  isNull,
  projects,
  sql,
  tasks,
  uploadReservations,
  users,
  videoAnnotations,
  videoApprovals,
  videoAssets,
  videoComments,
  videoVersions,
  workspaces,
  type Database,
  type ScopedRepository,
} from "@repo/db";
import {
  canDeleteVideoAsset,
  canManageProjectsAndWorkflow,
  canTransitionTaskCategory,
  canUploadVideoAsset,
  completeVideoUploadSchema,
  createVideoCommentSchema,
  DEFAULT_MULTIPART_CHUNK_BYTES,
  initiateVideoUploadSchema,
  presignUploadPartsSchema,
  submitReviewDecisionSchema,
  updateVideoVisibilitySchema,
  WORKSPACE_ROLES,
} from "@repo/shared";
import {
  buildOriginalVideoKey,
  buildPreviewPrefix,
  getQuantizedPresignTtl,
  type StorageClient,
} from "@repo/storage";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { assertInWorkspace } from "../lib/assert-in-workspace.js";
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
  rewriteVttSprite,
} from "../services/hls-rewriter.js";
import type { VideoQueueHandle } from "../services/video-queue.js";
import type { NotificationService } from "../services/notifications.js";
import { ensureWorkspaceWorkflowStatuses } from "../services/workflow-service.js";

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

export function createVideoRoutes(deps: VideoRoutesDeps): FastifyPluginAsyncZod {
  async function assertVersionAccess(
    repo: ScopedRepository,
    ctx: NonNullable<Awaited<ReturnType<typeof resolveVerifiedTenantContext>>>,
    versionId: string,
  ) {
    const [row] = await repo
      .select({
        version: videoVersions,
        asset: videoAssets,
        projectClientId: projects.clientId,
      })
      .from(videoVersions)
      .innerJoin(videoAssets, eq(videoVersions.assetId, videoAssets.id))
      .innerJoin(projects, eq(videoAssets.projectId, projects.id))
      .where(
        and(
          eq(videoVersions.id, versionId),
          eq(videoVersions.workspaceId, ctx.workspaceId),
          isNull(videoVersions.deletedAt),
          isNull(videoAssets.deletedAt),
        ),
      )
      .limit(1);

    if (!row) {
      throw new ApiHttpError(404, "VIDEO_NOT_FOUND", "Video version not found.");
    }

    if (ctx.role === "client_reviewer") {
      assertClientScope(ctx, {
        clientId: row.projectClientId,
        projectId: row.asset.projectId,
      });
      if (!row.asset.isClientVisible || !row.version.isClientVisible) {
        throw new ApiHttpError(
          403,
          "FORBIDDEN",
          "This video cut is not shared with clients.",
        );
      }
    }

    return row;
  }

  const repository = createRepository(deps.db);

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

        const assetConditions = [
          eq(videoAssets.workspaceId, ctx.workspaceId),
          eq(videoAssets.projectId, project.id),
          isNull(videoAssets.deletedAt),
        ];
        if (ctx.role === "client_reviewer") {
          assetConditions.push(eq(videoAssets.isClientVisible, true));
        }

        const assets = await repo
          .select()
          .from(videoAssets)
          .where(and(...assetConditions))
          .orderBy(desc(videoAssets.updatedAt));

        const versionConditions = [
          eq(videoVersions.workspaceId, ctx.workspaceId),
          isNull(videoVersions.deletedAt),
        ];
        if (ctx.role === "client_reviewer") {
          versionConditions.push(eq(videoVersions.isClientVisible, true));
        }

        const versions = await repo
          .select()
          .from(videoVersions)
          .where(and(...versionConditions))
          .orderBy(desc(videoVersions.versionNumber));

        const versionsByAsset = new Map<string, typeof versions>();
        for (const v of versions) {
          const list = versionsByAsset.get(v.assetId) ?? [];
          list.push(v);
          versionsByAsset.set(v.assetId, list);
        }

        return {
          assets: assets.map((asset) => ({
            ...asset,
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
          eq(videoAssets.workspaceId, ctx.workspaceId),
          eq(videoAssets.projectId, project.id),
          isNull(videoAssets.deletedAt),
        ];
        if (request.query.folderName) {
          assetConditions.push(
            eq(videoAssets.folderName, request.query.folderName),
          );
        } else if (request.query.unfiled) {
          assetConditions.push(isNull(videoAssets.folderName));
        }
        if (ctx.role === "client_reviewer") {
          assetConditions.push(eq(videoAssets.isClientVisible, true));
        }

        const assets = await repo
          .select()
          .from(videoAssets)
          .where(and(...assetConditions))
          .orderBy(asc(videoAssets.title));

        if (assets.length === 0) {
          return { files: [] };
        }

        const versionConditions = [
          eq(videoVersions.workspaceId, ctx.workspaceId),
          isNull(videoVersions.deletedAt),
        ];
        if (ctx.role === "client_reviewer") {
          versionConditions.push(eq(videoVersions.isClientVisible, true));
        }

        const versions = await repo
          .select()
          .from(videoVersions)
          .where(and(...versionConditions))
          .orderBy(desc(videoVersions.versionNumber));

        const latestByAsset = new Map<string, (typeof versions)[number]>();
        for (const v of versions) {
          if (!latestByAsset.has(v.assetId)) {
            latestByAsset.set(v.assetId, v);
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
          const fileName =
            latest.originalObjectKey.split("/").pop() || asset.title;
          const downloadUrl = await storage.presignGetObject(
            latest.originalObjectKey,
            900,
            fileName,
          );
          files.push({
            assetId: asset.id,
            versionId: latest.id,
            title: asset.title,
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
              total: sql<number>`coalesce(sum(${videoVersions.fileSizeBytes}), 0)::bigint`,
            })
            .from(videoVersions)
            .where(eq(videoVersions.workspaceId, ctx.workspaceId));

          const [reservedRow] = await tx
            .select({
              total: sql<number>`coalesce(sum(${uploadReservations.reservedBytes}), 0)::bigint`,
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
              .select({
                id: videoAssets.id,
                assetKind: videoAssets.assetKind,
              })
              .from(videoAssets)
              .where(
                and(
                  eq(videoAssets.id, assetId),
                  eq(videoAssets.workspaceId, ctx.workspaceId),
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

            if (
              !canUploadVideoAsset(
                ctx.role,
                existingAsset.assetKind,
                ctx.isPlatformAdmin,
              )
            ) {
              throw new ApiHttpError(
                403,
                "FORBIDDEN",
                "Your role cannot upload new versions to this asset.",
              );
            }

            const [maxVer] = await tx
              .select({
                maxV: sql<number>`coalesce(max(${videoVersions.versionNumber}), 0)::int`,
              })
              .from(videoVersions)
              .where(eq(videoVersions.assetId, assetId));

            nextVersionNumber = (maxVer?.maxV ?? 0) + 1;
          } else {
            await assertInWorkspace(tx, "task", body.taskId);
            assetId = generateId();
            await tx.insert(videoAssets).values({
              id: assetId,
              workspaceId: ctx.workspaceId,
              projectId: project.id,
              taskId: body.taskId ?? null,
              title: body.title,
              assetKind: body.assetKind,
              folderName: body.folderName ?? null,
              isClientVisible: body.isClientVisible,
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

          await tx.insert(videoVersions).values({
            id: versionId,
            workspaceId: ctx.workspaceId,
            assetId,
            versionNumber: nextVersionNumber,
            originalObjectKey: objectKey,
            fileSizeBytes: 0,
            transcodeStatus: "uploading",
            isClientVisible: body.isClientVisible,
            createdById: actor.userId,
          });

          const reservationId = generateId();
          const [resRow] = await tx
            .insert(uploadReservations)
            .values({
              id: reservationId,
              workspaceId: ctx.workspaceId,
              assetId,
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

        await storage.completeMultipartUpload(
          reservation.objectKey,
          reservation.uploadId,
          request.body.parts,
        );

        const head = await storage.headObject(reservation.objectKey);
        const actualBytes =
          head.contentLength > 0 ? head.contentLength : reservation.reservedBytes;

        const [version] = await repo
          .select({ versionNumber: videoVersions.versionNumber })
          .from(videoVersions)
          .where(eq(videoVersions.id, reservation.versionId))
          .limit(1);

        const previewPrefix = buildPreviewPrefix(
          ctx.workspaceId,
          reservation.assetId,
          version?.versionNumber ?? 1,
        );

        const isVideoFile = /\.(mp4|mov|mkv|webm|avi|m4v|mts|m2ts)$/i.test(
          reservation.objectKey,
        );
        const nextTranscodeStatus = isVideoFile ? "queued" : "ready";

        await repo.transaction(async (tx) => {
          await tx
            .update(uploadReservations)
            .set({
              status: "completed",
              actualBytes,
              updatedAt: new Date(),
            })
            .where(eq(uploadReservations.id, reservation.id));

          await tx
            .update(videoVersions)
            .set({
              fileSizeBytes: actualBytes,
              transcodeStatus: nextTranscodeStatus,
              updatedAt: new Date(),
            })
            .where(eq(videoVersions.id, reservation.versionId));

          await tx
            .update(videoAssets)
            .set({ updatedAt: new Date() })
            .where(eq(videoAssets.id, reservation.assetId));

          await tx.insert(auditLogs).values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            actorUserId: actor.userId,
            action: "video.uploaded",
            targetType: "video_version",
            targetId: reservation.versionId,
            ipAddress: getClientIp(request),
            userAgent: getUserAgent(request),
            metadata: {
              assetId: reservation.assetId,
              actualBytes,
            },
          });
        });

        if (isVideoFile) {
          await deps.videoQueue?.enqueueTranscode({
            workspaceId: ctx.workspaceId,
            assetId: reservation.assetId,
            versionId: reservation.versionId,
            originalObjectKey: reservation.objectKey,
            previewPrefix,
          });
        }

        return {
          completed: true,
          assetId: reservation.assetId,
          versionId: reservation.versionId,
          actualBytes,
          transcodeStatus: nextTranscodeStatus,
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

        await repo
          .update(uploadReservations)
          .set({ status: "aborted", updatedAt: new Date() })
          .where(eq(uploadReservations.id, reservation.id));

        await repo
          .update(videoVersions)
          .set({ transcodeStatus: "failed", transcodeError: "Upload aborted", updatedAt: new Date() })
          .where(eq(videoVersions.id, reservation.versionId));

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
            "Only agency owners or project managers can change client visibility.",
          );
        }

        const [version] = await repo
          .select()
          .from(videoVersions)
          .where(
            and(
              eq(videoVersions.id, request.params.versionId),
              eq(videoVersions.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!version) {
          throw new ApiHttpError(404, "VIDEO_NOT_FOUND", "Video version not found.");
        }

        const [updated] = await repo
          .update(videoVersions)
          .set({
            isClientVisible: request.body.isClientVisible,
            updatedAt: new Date(),
          })
          .where(eq(videoVersions.id, version.id))
          .returning();

        if (request.body.isClientVisible) {
          await repo
            .update(videoAssets)
            .set({ isClientVisible: true, updatedAt: new Date() })
            .where(eq(videoAssets.id, version.assetId));
        }

        return { version: updated };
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
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireWorkspaceMember(ctx, WORKSPACE_ROLES);

        const row = await assertVersionAccess(repo, ctx, request.params.versionId);

        const allVersions = await repo
          .select()
          .from(videoVersions)
          .where(
            and(
              eq(videoVersions.assetId, row.asset.id),
              eq(videoVersions.workspaceId, ctx.workspaceId),
              isNull(videoVersions.deletedAt),
              ...(ctx.role === "client_reviewer"
                ? [eq(videoVersions.isClientVisible, true)]
                : []),
            ),
          )
          .orderBy(desc(videoVersions.versionNumber));

        const commentConditions = [
          eq(videoComments.versionId, row.version.id),
          eq(videoComments.workspaceId, ctx.workspaceId),
        ];
        if (ctx.role === "client_reviewer") {
          commentConditions.push(eq(videoComments.visibility, "client"));
        }

        const comments = await repo
          .select({
            id: videoComments.id,
            versionId: videoComments.versionId,
            parentId: videoComments.parentId,
            authorUserId: videoComments.authorUserId,
            authorName: users.name,
            guestName: videoComments.guestName,
            timestampMs: videoComments.timestampMs,
            frameNumber: videoComments.frameNumber,
            body: videoComments.body,
            visibility: videoComments.visibility,
            resolvedAt: videoComments.resolvedAt,
            createdAt: videoComments.createdAt,
          })
          .from(videoComments)
          .leftJoin(users, eq(videoComments.authorUserId, users.id))
          .where(and(...commentConditions))
          .orderBy(asc(videoComments.timestampMs), asc(videoComments.createdAt));

        const allAnnotations = await repo
          .select()
          .from(videoAnnotations)
          .where(
            and(
              eq(videoAnnotations.versionId, row.version.id),
              eq(videoAnnotations.workspaceId, ctx.workspaceId),
            ),
          )
          .orderBy(asc(videoAnnotations.timestampMs));

        const visibleCommentIds = new Set(comments.map((c) => c.id));
        const annotations =
          ctx.role === "client_reviewer"
            ? allAnnotations.filter(
                (ann) => !ann.commentId || visibleCommentIds.has(ann.commentId),
              )
            : allAnnotations;

        const approvals = await repo
          .select()
          .from(videoApprovals)
          .where(
            and(
              eq(videoApprovals.versionId, row.version.id),
              eq(videoApprovals.workspaceId, ctx.workspaceId),
            ),
          )
          .orderBy(desc(videoApprovals.createdAt));

        const posterUrl =
          row.version.posterKey && deps.storage
            ? await deps.storage.presignGetObject(
                row.version.posterKey,
                getQuantizedPresignTtl(),
              )
            : null;

        return {
          asset: row.asset,
          version: row.version,
          versions: allVersions,
          posterUrl,
          comments: comments.map((c) => ({
            ...c,
            authorDisplayName:
              ctx.role === "client_reviewer" && c.authorUserId
                ? "Studio Team"
                : (c.authorName ?? c.guestName ?? "Reviewer"),
          })),
          annotations,
          approvals,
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
        const row = await assertVersionAccess(repo, ctx, request.params.versionId);
        if (
          ctx.role === "client_reviewer" &&
          !row.version.clientDownloadEnabled
        ) {
          throw new ApiHttpError(
            403,
            "CLIENT_DOWNLOAD_DISABLED",
            "Client downloads are disabled for this video.",
          );
        }
        const origName =
          row.version.originalObjectKey.split("/").pop() ??
          `${row.asset.title}-v${row.version.versionNumber}.mp4`;
        const downloadUrl = await storage.presignGetObject(
          row.version.originalObjectKey,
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
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx, [
          "platform_admin",
          "agency_owner",
          "project_manager",
        ]);

        const row = await assertVersionAccess(repo, ctx, request.params.versionId);
        const [updated] = await repo
          .update(videoVersions)
          .set({ clientDownloadEnabled: request.body.clientDownloadEnabled })
          .where(
            and(
              eq(videoVersions.id, row.version.id),
              eq(videoVersions.workspaceId, ctx.workspaceId),
            ),
          )
          .returning();

        return { version: updated };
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
        const row = await assertVersionAccess(repo, ctx, request.params.versionId);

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
        const row = await assertVersionAccess(repo, ctx, request.params.versionId);
        const prefix = buildPreviewPrefix(
          ctx.workspaceId,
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
        const row = await assertVersionAccess(repo, ctx, request.params.versionId);
        if (!row.version.vttSpriteKey) {
          throw new ApiHttpError(404, "VTT_NOT_FOUND", "Thumbnail sprites not ready.");
        }

        const prefix = buildPreviewPrefix(
          ctx.workspaceId,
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
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx);

        const row = await assertVersionAccess(repo, ctx, request.params.versionId);
        const visibility =
          ctx.role === "client_reviewer" ? "client" : request.body.visibility;

        const commentId = generateId();
        if (request.body.parentId) {
          const [parent] = await repo
            .select({ visibility: videoComments.visibility })
            .from(videoComments)
            .where(
              and(
                eq(videoComments.id, request.body.parentId),
                eq(videoComments.versionId, row.version.id),
              ),
            )
            .limit(1);
          // A client cannot see internal comments, so cannot reply to one.
          if (!parent || (ctx.role === "client_reviewer" && parent.visibility !== "client")) {
            throw new ApiHttpError(404, "COMMENT_NOT_FOUND", "Parent comment not found.");
          }
        }

        const [comment] = await repo
          .insert(videoComments)
          .values({
            id: commentId,
            workspaceId: ctx.workspaceId,
            versionId: row.version.id,
            parentId: request.body.parentId ?? null,
            authorUserId: actor.userId,
            timestampMs: request.body.timestampMs,
            frameNumber: request.body.frameNumber,
            body: request.body.body,
            visibility,
          })
          .returning();

        let annotation = null;
        if (request.body.annotation) {
          const [ann] = await repo
            .insert(videoAnnotations)
            .values({
              id: generateId(),
              workspaceId: ctx.workspaceId,
              versionId: row.version.id,
              commentId,
              authorUserId: actor.userId,
              timestampMs: request.body.timestampMs,
              frameNumber: request.body.frameNumber,
              aspectRatio: request.body.annotation.aspectRatio,
              elements: request.body.annotation.elements,
            })
            .returning();
          annotation = ann ?? null;
        }

        // The uploader and the project team need to know that feedback landed.
        const reviewerRecipients = new Set<string>();
        if (row.version.createdById && row.version.createdById !== actor.userId) {
          reviewerRecipients.add(row.version.createdById);
        }
        if (row.asset.createdById && row.asset.createdById !== actor.userId) {
          reviewerRecipients.add(row.asset.createdById);
        }
        for (const userId of reviewerRecipients) {
          // users is global, so read it through the asset that named this person.
          const [recipient] = await repo
            .select({ id: users.id, name: users.name, email: users.email })
            .from(videoAssets)
            .innerJoin(users, eq(users.id, userId))
            .where(eq(videoAssets.id, row.asset.id))
            .limit(1);
          if (!recipient) continue;
          await deps.notificationService?.notify({
            workspaceId: ctx.workspaceId,
            userId: recipient.id,
            type: "video_comment",
            title: `${actor.name} commented on ${row.asset.title}`,
            body: request.body.body.slice(0, 140),
            linkUrl: `/projects/${encodeURIComponent(row.asset.projectId)}/videos/${encodeURIComponent(row.version.id)}`,
            recipientEmail: recipient.email,
            recipientName: recipient.name,
            dedupeKey: `video-comment:${commentId}:${recipient.id}`,
          });
        }

        return reply.status(201).send({ comment, annotation });
      },
    );

    app.post(
      "/api/v1/workspace/videos/versions/:versionId/review",
      {
        schema: {
          params: z.object({ versionId: z.string().min(1) }),
          body: submitReviewDecisionSchema,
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

        const row = await assertVersionAccess(repo, ctx, request.params.versionId);
        const [approval] = await repo
          .insert(videoApprovals)
          .values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            versionId: row.version.id,
            projectId: row.asset.projectId,
            actorUserId: actor.userId,
            decision: request.body.decision,
            note: request.body.note ?? null,
          })
          .returning();

        await repo.insert(auditLogs).values({
          id: generateId(),
          workspaceId: ctx.workspaceId,
          actorUserId: actor.userId,
          action: `video.${request.body.decision}`,
          targetType: "video_version",
          targetId: row.version.id,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: { projectId: row.asset.projectId },
        });

        const approved = request.body.decision === "approved";

        // PRD module 4: approving or requesting changes updates the linked
        // task status automatically. Editors and scriptwriters may record
        // feedback, but they may not move a task into or out of a restricted
        // status, so the task only follows a decision made by an owner, a
        // project manager, or a client reviewer.
        if (row.asset.taskId) {
          const targetCategory = approved ? "approved" : "changes_requested";
          const actorMayMoveTask =
            ctx.role === "agency_owner" ||
            ctx.role === "project_manager" ||
            ctx.role === "client_reviewer" ||
            ctx.isPlatformAdmin;

          if (actorMayMoveTask) {
            const statuses = await ensureWorkspaceWorkflowStatuses(
              repo,
            );
            const targetStatus = statuses.find(
              (status) => status.systemCategory === targetCategory,
            );
            const [linkedTask] = await repo
              .select({
                id: tasks.id,
                statusId: tasks.statusId,
              })
              .from(tasks)
              .where(
                and(
                  eq(tasks.id, row.asset.taskId),
                  eq(tasks.workspaceId, ctx.workspaceId),
                ),
              )
              .limit(1);

            const currentStatus = statuses.find(
              (status) => status.id === linkedTask?.statusId,
            );

            if (
              linkedTask &&
              targetStatus &&
              currentStatus &&
              currentStatus.id !== targetStatus.id &&
              canTransitionTaskCategory(
                ctx.role,
                currentStatus.systemCategory,
                targetStatus.systemCategory,
                // A client reviewer cannot edit tasks directly, but their
                // approval is the authoritative business decision and moves
                // the linked task through the workflow.
                ctx.isPlatformAdmin || ctx.role === "client_reviewer",
              )
            ) {
              await repo
                .update(tasks)
                .set({
                  statusId: targetStatus.id,
                  updatedAt: new Date(),
                })
                .where(eq(tasks.id, linkedTask.id));

              await repo.insert(auditLogs).values({
                id: generateId(),
                workspaceId: ctx.workspaceId,
                actorUserId: actor.userId,
                action: `task.status_changed_from_review`,
                targetType: "task",
                targetId: linkedTask.id,
                ipAddress: getClientIp(request),
                userAgent: getUserAgent(request),
                metadata: {
                  fromStatus: currentStatus.systemCategory,
                  toStatus: targetStatus.systemCategory,
                  decision: request.body.decision,
                  versionId: row.version.id,
                },
              });
            }
          }
        }

        const reviewRecipients = new Set<string>();
        if (row.version.createdById && row.version.createdById !== actor.userId) {
          reviewRecipients.add(row.version.createdById);
        }
        if (row.asset.createdById && row.asset.createdById !== actor.userId) {
          reviewRecipients.add(row.asset.createdById);
        }
        for (const userId of reviewRecipients) {
          // users is global, so read it through the asset that named this person.
          const [recipient] = await repo
            .select({ id: users.id, name: users.name, email: users.email })
            .from(videoAssets)
            .innerJoin(users, eq(users.id, userId))
            .where(eq(videoAssets.id, row.asset.id))
            .limit(1);
          if (!recipient) continue;
          await deps.notificationService?.notify({
            workspaceId: ctx.workspaceId,
            userId: recipient.id,
            type: approved ? "approval" : "changes_requested",
            title: approved
              ? `${actor.name} approved ${row.asset.title}`
              : `${actor.name} requested changes on ${row.asset.title}`,
            body:
              request.body.note?.slice(0, 140) ??
              (approved
                ? "The cut is approved and ready to deliver."
                : "The cut needs another pass before delivery."),
            linkUrl: `/projects/${encodeURIComponent(row.asset.projectId)}/videos/${encodeURIComponent(row.version.id)}`,
            recipientEmail: recipient.email,
            recipientName: recipient.name,
            dedupeKey: `video-review:${approval?.id ?? row.version.id}:${recipient.id}`,
          });
        }

        return reply.status(201).send({ approval });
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
          .from(videoAssets)
          .where(
            and(
              eq(videoAssets.id, request.params.assetId),
              eq(videoAssets.workspaceId, ctx.workspaceId),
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

        const versions = await repo
          .select({
            originalObjectKey: videoVersions.originalObjectKey,
            hlsMasterKey: videoVersions.hlsMasterKey,
            posterKey: videoVersions.posterKey,
            vttSpriteKey: videoVersions.vttSpriteKey,
          })
          .from(videoVersions)
          .where(
            and(
              eq(videoVersions.assetId, asset.id),
              eq(videoVersions.workspaceId, ctx.workspaceId),
            ),
          );

        const keysToDelete = versions
          .flatMap((v) => [
            v.originalObjectKey,
            v.hlsMasterKey,
            v.posterKey,
            v.vttSpriteKey,
          ])
          .filter((k): k is string => Boolean(k));

        if (deps.storage && keysToDelete.length > 0) {
          try {
            await deps.storage.deleteObjects(keysToDelete);
          } catch {
            // Storage cleanup failure should not block DB deletion.
          }
        }

        await repo
          .delete(videoAssets)
          .where(
            and(
              eq(videoAssets.id, asset.id),
              eq(videoAssets.workspaceId, ctx.workspaceId),
            ),
          );

        await repo.insert(auditLogs).values({
          id: generateId(),
          workspaceId: ctx.workspaceId,
          actorUserId: actor.userId,
          action: "video.asset_deleted",
          targetType: "video_asset",
          targetId: asset.id,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: { projectId: asset.projectId, title: asset.title },
        });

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
            version: videoVersions,
            assetProjectId: videoAssets.projectId,
          })
          .from(videoVersions)
          .innerJoin(videoAssets, eq(videoVersions.assetId, videoAssets.id))
          .where(
            and(
              eq(videoVersions.id, request.params.versionId),
              eq(videoVersions.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!row) {
          throw new ApiHttpError(404, "VIDEO_NOT_FOUND", "Video version not found.");
        }

        if (
          !canDeleteVideoAsset(
            ctx.role,
            row.version.createdById,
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

        const keysToDelete = [
          row.version.originalObjectKey,
          row.version.hlsMasterKey,
          row.version.posterKey,
          row.version.vttSpriteKey,
        ].filter((k): k is string => Boolean(k));

        if (deps.storage && keysToDelete.length > 0) {
          try {
            await deps.storage.deleteObjects(keysToDelete);
          } catch {
            // Storage cleanup failure should not block DB deletion.
          }
        }

        const siblingVersions = await repo
          .select({ id: videoVersions.id })
          .from(videoVersions)
          .where(
            and(
              eq(videoVersions.assetId, row.version.assetId),
              eq(videoVersions.workspaceId, ctx.workspaceId),
            ),
          );

        let assetDeleted = false;
        if (siblingVersions.length <= 1) {
          await repo
            .delete(videoAssets)
            .where(
              and(
                eq(videoAssets.id, row.version.assetId),
                eq(videoAssets.workspaceId, ctx.workspaceId),
              ),
            );
          assetDeleted = true;
        } else {
          await repo
            .delete(videoVersions)
            .where(
              and(
                eq(videoVersions.id, row.version.id),
                eq(videoVersions.workspaceId, ctx.workspaceId),
              ),
            );
        }

        await repo.insert(auditLogs).values({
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
            assetId: row.version.assetId,
            assetDeleted,
          },
        });

        return {
          deleted: true,
          versionId: row.version.id,
          assetDeleted,
        };
      },
    );
  };
}
