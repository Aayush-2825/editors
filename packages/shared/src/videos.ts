import { z } from "zod";
import { canManageProjectsAndWorkflow } from "./projects.js";
import type { WorkspaceRole } from "./roles.js";
import { BYTES_PER_GB, expectedRowVersionSchema } from "./statuses.js";

/** Maximum single video upload size (20 GB decimal, matching R2 billing). */
export const MAX_VIDEO_UPLOAD_BYTES = 20 * BYTES_PER_GB;

/** Default multipart chunk size (32 MB) for direct browser R2/MinIO uploads. */
export const DEFAULT_MULTIPART_CHUNK_BYTES = 32 * 1024 * 1024;

export const VIDEO_ASSET_KINDS = ["edit", "reference"] as const;
export type VideoAssetKind = (typeof VIDEO_ASSET_KINDS)[number];
export const videoAssetKindSchema = z.enum(VIDEO_ASSET_KINDS);

/**
 * RBAC check for initiating a file or video upload:
 * - `platform_admin`, `agency_owner`, `project_manager`: can upload both `edit` cuts and `reference` materials.
 * - `scriptwriter`: can upload `reference` materials (scripts/briefs) and `edit` cuts.
 * - `editor`: can upload `edit` cuts only (reference materials are owned by agency/PM/scriptwriter).
 * - `client_reviewer`: cannot upload any assets.
 */
export function canUploadVideoAsset(
  role: WorkspaceRole | null,
  assetKind: VideoAssetKind = "edit",
  isPlatformAdmin = false,
): boolean {
  if (canManageProjectsAndWorkflow(role, isPlatformAdmin)) {
    return true;
  }
  if (role === "scriptwriter") {
    return true;
  }
  if (role === "editor") {
    return assetKind === "edit";
  }
  return false;
}

/**
 * RBAC check for deleting an uploaded asset or version:
 * - `platform_admin`, `agency_owner`, `project_manager`: can delete any asset or version.
 * - `editor`, `scriptwriter`: can only delete assets/versions they uploaded themselves.
 * - `client_reviewer`: cannot delete any assets or versions.
 */
export function canDeleteVideoAsset(
  role: WorkspaceRole | null,
  createdById: string | null | undefined,
  actorUserId: string | null | undefined,
  isPlatformAdmin = false,
): boolean {
  if (canManageProjectsAndWorkflow(role, isPlatformAdmin)) {
    return true;
  }
  if (role === "editor" || role === "scriptwriter") {
    return Boolean(createdById && actorUserId && createdById === actorUserId);
  }
  return false;
}

export const VIDEO_TRANSCODE_STATUSES = [
  "uploading",
  "queued",
  "processing",
  "ready",
  "failed",
] as const;
export type VideoTranscodeStatus = (typeof VIDEO_TRANSCODE_STATUSES)[number];
export const videoTranscodeStatusSchema = z.enum(VIDEO_TRANSCODE_STATUSES);

export const UPLOAD_RESERVATION_STATUSES = [
  "reserved",
  "completed",
  "aborted",
  "expired",
] as const;
export type UploadReservationStatus = (typeof UPLOAD_RESERVATION_STATUSES)[number];

export const COMMENT_VISIBILITIES = ["internal", "client"] as const;
export type CommentVisibility = (typeof COMMENT_VISIBILITIES)[number];
export const commentVisibilitySchema = z.enum(COMMENT_VISIBILITIES);

export const SHARE_LINK_SCOPES = ["video", "folder"] as const;
export type ShareLinkScope = (typeof SHARE_LINK_SCOPES)[number];
export const shareLinkScopeSchema = z.enum(SHARE_LINK_SCOPES);

export const SHARE_LINK_MODES = ["review", "presentation"] as const;
export type ShareLinkMode = (typeof SHARE_LINK_MODES)[number];
export const shareLinkModeSchema = z.enum(SHARE_LINK_MODES);

export const REVIEW_DECISIONS = ["approved", "changes_requested"] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];
export const reviewDecisionSchema = z.enum(REVIEW_DECISIONS);

/**
 * Normalized Excalidraw element coordinate subset stored in `0..1` relative
 * to the video frame width & height so annotations scale cleanly across
 * 16:9, 9:16, 1:1, and 4:5 aspect ratios.
 */
export const normalizedAnnotationElementSchema = z
  .object({
    id: z.string().min(1),
    type: z.string().min(1),
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().optional(),
    height: z.number().finite().optional(),
    strokeColor: z.string().optional(),
    backgroundColor: z.string().optional(),
    strokeWidth: z.number().finite().optional(),
    points: z.array(z.tuple([z.number().finite(), z.number().finite()])).optional(),
    text: z.string().optional(),
  })
  .passthrough();

export type NormalizedAnnotationElement = z.infer<
  typeof normalizedAnnotationElementSchema
>;

export function normalizeExcalidrawElements(
  elements: readonly Record<string, unknown>[],
  canvasWidth: number,
  canvasHeight: number,
): NormalizedAnnotationElement[] {
  const safeW = canvasWidth > 0 ? canvasWidth : 1;
  const safeH = canvasHeight > 0 ? canvasHeight : 1;

  return elements.map((el) => {
    const x = typeof el.x === "number" ? el.x / safeW : 0;
    const y = typeof el.y === "number" ? el.y / safeH : 0;
    const width = typeof el.width === "number" ? el.width / safeW : undefined;
    const height = typeof el.height === "number" ? el.height / safeH : undefined;
    const points = Array.isArray(el.points)
      ? el.points.map((pt) => {
          if (Array.isArray(pt) && pt.length >= 2) {
            return [Number(pt[0]) / safeW, Number(pt[1]) / safeH] as [
              number,
              number,
            ];
          }
          return [0, 0] as [number, number];
        })
      : undefined;

    return {
      ...el,
      id: typeof el.id === "string" ? el.id : "el",
      type: typeof el.type === "string" ? el.type : "freedraw",
      x,
      y,
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(points !== undefined ? { points } : {}),
    };
  });
}

export function denormalizeExcalidrawElements(
  elements: readonly NormalizedAnnotationElement[],
  canvasWidth: number,
  canvasHeight: number,
): Record<string, unknown>[] {
  const safeW = canvasWidth > 0 ? canvasWidth : 1;
  const safeH = canvasHeight > 0 ? canvasHeight : 1;

  return elements.map((el) => ({
    ...el,
    x: el.x * safeW,
    y: el.y * safeH,
    ...(el.width !== undefined ? { width: el.width * safeW } : {}),
    ...(el.height !== undefined ? { height: el.height * safeH } : {}),
    ...(el.points !== undefined
      ? {
          points: el.points.map(([px, py]) => [px * safeW, py * safeH]),
        }
      : {}),
  }));
}

export const initiateVideoUploadSchema = z.object({
  projectId: z.string().trim().min(1),
  taskId: z.string().trim().min(1).nullable().optional(),
  assetId: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1).max(200),
  folderName: z.string().trim().max(120).nullable().optional(),
  fileName: z.string().trim().min(1).max(255),
  contentType: z.string().trim().min(1).max(120).default("video/mp4"),
  fileSizeBytes: z.number().int().positive().max(MAX_VIDEO_UPLOAD_BYTES),
  assetKind: videoAssetKindSchema.default("edit"),
  isClientVisible: z.boolean().default(false),
});

export type InitiateVideoUploadInput = z.infer<typeof initiateVideoUploadSchema>;

export const presignUploadPartsSchema = z.object({
  partNumbers: z.array(z.number().int().min(1).max(10_000)).min(1).max(100),
});

export const completeVideoUploadSchema = z.object({
  parts: z
    .array(
      z.object({
        partNumber: z.number().int().min(1).max(10_000),
        eTag: z.string().trim().min(1),
      }),
    )
    .min(1),
});

export const updateVideoVisibilitySchema = z.object({
  isClientVisible: z.boolean(),
});

export const updateVideoAssetSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  folderName: z.string().trim().max(120).nullable().optional(),
});

export const createProjectFolderSchema = z.object({
  name: z.string().trim().min(1).max(120),
});

export const updateProjectClientAccessSchema = z.object({
  memberId: z.string().trim().min(1),
  granted: z.boolean(),
});

/** Strict: per-folder assignment is deferred, so `folderName` is refused, not ignored. */
export const assignProjectMemberSchema = z.strictObject({
  memberId: z.string().trim().min(1),
  assigned: z.boolean(),
});

export const createVideoCommentSchema = z.object({
  timestampMs: z.number().int().min(0),
  frameNumber: z.number().int().min(0).default(0),
  body: z.string().trim().min(1).max(4000),
  parentId: z.string().trim().min(1).nullable().optional(),
  // No default: the comment command sets the audience (D9).
  visibility: commentVisibilitySchema.optional(),
  annotation: z
    .object({
      aspectRatio: z.string().trim().min(1).max(20).default("16:9"),
      elements: z.array(normalizedAnnotationElementSchema).min(1),
    })
    .optional(),
});

export const createShareLinkSchema = z.object({
  scope: shareLinkScopeSchema,
  mode: shareLinkModeSchema.default("review"),
  assetId: z.string().trim().min(1).optional(),
  projectId: z.string().trim().min(1).optional(),
  folderName: z.string().trim().min(1).max(120).optional(),
  passcode: z.string().trim().min(4).max(64).optional(),
  expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
  canComment: z.boolean().default(true),
  // §7.1: a link approves only when its creator opts in.
  canApprove: z.boolean().default(false),
  canDownload: z.boolean().default(false),
});

/** `DELETE /share-links/:id` body: revoking is a state change (§6.6). */
export const revokeShareLinkSchema = z.object({
  expectedRowVersion: expectedRowVersionSchema,
});

export const guestSessionSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().toLowerCase().email(),
  passcode: z.string().trim().max(64).optional(),
  notifyOnReplies: z.boolean().default(false),
});

export const submitReviewDecisionSchema = z.object({
  decision: reviewDecisionSchema,
  note: z.string().trim().max(2000).optional(),
});

/** Formats milliseconds into SMPTE-like `MM:SS:FF` or `HH:MM:SS` timecode. */
export function formatTimecodeMs(ms: number, fps = 24): string {
  const safeMs = Math.max(0, Math.floor(ms));
  const totalSeconds = Math.floor(safeMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const frames = Math.floor(((safeMs % 1000) / 1000) * (fps > 0 ? fps : 24));
  const pad = (n: number) => String(n).padStart(2, "0");
  return hours > 0
    ? `${pad(hours)}:${pad(minutes)}:${pad(seconds)}:${pad(frames)}`
    : `${pad(minutes)}:${pad(seconds)}:${pad(frames)}`;
}
