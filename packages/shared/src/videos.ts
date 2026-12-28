import { mentionsSchema } from "./input.js";
export { COMMENT_MENTIONS_LIMIT, MENTION_CANDIDATES_LIMIT } from "./input.js";
import { z } from "zod";
import { pageQuerySchema } from "./pagination.js";
import { SHARE_LINK_LABEL_LENGTH } from "./review.js";
import { SCRIPT_BLOCK_ID_LENGTH } from "./script-limits.js";
import { STORED_LINK_SCOPES } from "./scripts.js";
import { BYTES_PER_GB, expectedRowVersionSchema } from "./statuses.js";

/** Maximum single video upload size (20 GB decimal, matching R2 billing). */
export const MAX_VIDEO_UPLOAD_BYTES = 20 * BYTES_PER_GB;

/** Default multipart chunk size (32 MB) for direct browser R2/MinIO uploads. */
export const DEFAULT_MULTIPART_CHUNK_BYTES = 32 * 1024 * 1024;

export const VIDEO_ASSET_KINDS = ["edit", "reference"] as const;
export type VideoAssetKind = (typeof VIDEO_ASSET_KINDS)[number];
export const videoAssetKindSchema = z.enum(VIDEO_ASSET_KINDS);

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

export const SHARE_LINK_SCOPES = ["video", "folder", "script", "storyboard", "canvas"] as const;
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

/** To the client, a first note takes the replies named with it; the others stay with the team. */
export const changeCommentAudienceSchema = z
  .object({
    audience: z.enum(["internal", "client"]),
    replyIds: z.array(z.string().min(1)).max(200).optional(),
  })
  .refine((body) => body.audience === "client" || body.replyIds === undefined, {
    path: ["replyIds"],
    message: "Every reply goes back to the team with its note.",
  });

/** The switches of a version for clients; each is made on the copy its maker saw. */
export const updateVideoVisibilitySchema = z.object({
  isClientVisible: z.boolean(),
  expectedRowVersion: z.number().int().min(0),
});
export const updateDownloadAccessSchema = z.object({
  clientDownloadEnabled: z.boolean(),
  expectedRowVersion: z.number().int().min(0),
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

/** A comment is pinned to a source frame (§9.2); `null` is a general note. */
export const mentionCandidatesQuerySchema = z.object({
  /** Of the comment being written; a client's is always to the client. */
  audience: commentVisibilitySchema.default("internal"),
  q: z.string().trim().max(100).optional(),
});

export const createVideoCommentSchema = z.object({
  frame: z.number().int().min(0).max(2_147_483_647).nullable(),
  body: z.string().trim().min(1).max(4000),
  parentId: z.string().trim().min(1).nullable().optional(),
  // No default: the comment command sets the audience (D9).
  visibility: commentVisibilitySchema.optional(),
  // Drawing is not accepted; declared only so the route can refuse it with 422.
  annotation: z.unknown().optional(),
  mentions: mentionsSchema,
});

/** `POST /comments/:commentId/discuss`: the team's thread about a note the client reads. */
export const discussCommentSchema = z.strictObject({
  body: createVideoCommentSchema.shape.body,
  mentions: mentionsSchema,
});

/** A comment on a task: always the team's, so neither a frame nor an audience (P2-A). */
export const createTaskCommentSchema = z.strictObject({
  body: createVideoCommentSchema.shape.body,
  parentId: createVideoCommentSchema.shape.parentId,
  mentions: mentionsSchema,
});

/** `POST /script-versions/:versionId/comments`, and the same on a share link: beside a block, or on the version as a whole. */
export const createScriptVersionCommentSchema = z.strictObject({
  body: createVideoCommentSchema.shape.body,
  parentId: createVideoCommentSchema.shape.parentId,
  blockId: z.string().trim().min(1).max(SCRIPT_BLOCK_ID_LENGTH).nullable().optional(),
  // As on a video: the comment command sets the audience (D9).
  visibility: commentVisibilitySchema.optional(),
  mentions: mentionsSchema,
});

export const createShareLinkSchema = z.object({
  scope: shareLinkScopeSchema,
  mode: shareLinkModeSchema.default("review"),
  assetId: z.string().trim().min(1).optional(),
  projectId: z.string().trim().min(1).optional(),
  folderName: z.string().trim().min(1).max(120).optional(),
  scriptId: z.string().trim().min(1).optional(),
  storyboardId: z.string().trim().min(1).optional(),
  passcode: z.string().trim().min(4).max(64).optional(),
  expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
  canComment: z.boolean().default(true),
  // §7.1: a link approves only when its creator opts in.
  canApprove: z.boolean().default(false),
  canDownload: z.boolean().default(false),
});

/** `GET /share-links`: the registry's filters. */
export const shareLinkListQuerySchema = pageQuerySchema.extend({
  projectId: z.string().optional(),
  status: z.enum(["active", "expired", "revoked"]).optional(),
  scopeType: z.enum(STORED_LINK_SCOPES).optional(),
});

/** `PATCH /share-links/:id`. What a link shows and how never change: make another. Null takes away. */
export const updateShareLinkSchema = z
  .strictObject({
    expectedRowVersion: expectedRowVersionSchema,
    label: z.string().trim().min(1).max(SHARE_LINK_LABEL_LENGTH).nullable().optional(),
    expiresAt: createShareLinkSchema.shape.expiresAt.refine((value) => value == null || Date.parse(value) > Date.now(), "Choose a time to come."),
    passcode: z.string().trim().min(4).max(64).nullable().optional(),
    canComment: z.boolean().optional(),
    canApprove: z.boolean().optional(),
    canDownload: z.boolean().optional(),
  })
  .refine(
    (body) => Object.entries(body).some(([key, value]) => key !== "expectedRowVersion" && value !== undefined),
    "Name something to change.",
  );
export type UpdateShareLinkInput = z.infer<typeof updateShareLinkSchema>;

/** `DELETE /share-links/:id` body: revoking is a state change (§6.6). */
export const revokeShareLinkSchema = z.object({
  expectedRowVersion: expectedRowVersionSchema,
});

/** `POST /share/:token/verification/confirm`. */
export const guestCodeSchema = z.object({ code: z.string().trim().regex(/^[0-9]{6}$/, "Enter the six digits of the code.") });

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
