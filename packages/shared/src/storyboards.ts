/** Requests about storyboards (STORYBOARDS-PLAN §5). Every limit has a `CHECK` in the database. */
import { z } from "zod";
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from "./pagination.js";
import {
  STORYBOARD_ASPECT_RATIOS,
  STORYBOARD_CAPTION_LENGTH,
  STORYBOARD_IMAGE_MAX_BYTES,
  STORYBOARD_IMAGE_TYPES,
  STORYBOARD_MAX_DURATION_MS,
  STORYBOARD_NOTES_LENGTH,
  STORYBOARD_SHOT_NUMBER_LENGTH,
  STORYBOARD_TITLE_LENGTH,
  STORYBOARD_VERSION_LABEL_LENGTH,
} from "./storyboard-limits.js";
import { SCRIPT_BLOCK_ID_LENGTH } from "./script-limits.js";
import { commentVisibilitySchema, createVideoCommentSchema } from "./videos.js";

const id = z.string().min(1).max(100);
const rowVersion = z.number().int().min(0);
const title = z.string().trim().min(1).max(STORYBOARD_TITLE_LENGTH);

export const storyboardsQuerySchema = z.object({
  archived: z.enum(["true", "false"]).default("false"),
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
});
export const createStoryboardSchema = z
  .object({ title, aspectRatio: z.enum(STORYBOARD_ASPECT_RATIOS).optional(), deliverableId: id.optional() })
  .strict();
export const updateStoryboardSchema = z
  .object({ title: title.optional(), aspectRatio: z.enum(STORYBOARD_ASPECT_RATIOS).optional(), deliverableId: id.nullable().optional(), expectedRowVersion: rowVersion })
  .strict();
export const storyboardRowVersionSchema = z.object({ expectedRowVersion: rowVersion }).strict();
export const storyboardDeleteQuerySchema = z.object({ expectedRowVersion: z.coerce.number().int().min(0) });

const frameFields = {
  shotNumber: z.string().max(STORYBOARD_SHOT_NUMBER_LENGTH),
  caption: z.string().max(STORYBOARD_CAPTION_LENGTH),
  notes: z.string().max(STORYBOARD_NOTES_LENGTH),
  durationMs: z.number().int().min(0).max(STORYBOARD_MAX_DURATION_MS).nullable(),
};
export const createFrameSchema = z
  .object({ shotNumber: frameFields.shotNumber, caption: frameFields.caption, notes: frameFields.notes, durationMs: frameFields.durationMs, imageId: id.nullable() })
  .partial()
  .strict();
export const updateFrameSchema = createFrameSchema.extend({ expectedRowVersion: rowVersion }).strict();
/** The frames it lands between; `null` is that end of the board. */
export const reorderFrameSchema = z.object({ afterId: id.nullable(), beforeId: id.nullable(), expectedRowVersion: rowVersion }).strict();

export type CreateStoryboardInput = z.infer<typeof createStoryboardSchema>;
export type UpdateStoryboardInput = z.infer<typeof updateStoryboardSchema>;
export type CreateFrameInput = z.infer<typeof createFrameSchema>;
export type UpdateFrameInput = z.infer<typeof updateFrameSchema>;
export type ReorderFrameInput = z.infer<typeof reorderFrameSchema>;
export const createStoryboardImageSchema = z
  .object({ contentType: z.enum(STORYBOARD_IMAGE_TYPES), size: z.number().int().min(1).max(STORYBOARD_IMAGE_MAX_BYTES) })
  .strict();
export type CreateStoryboardImageInput = z.infer<typeof createStoryboardImageSchema>;
/** Replaces all three: `null` takes a link away. A script's shot is its block, by id; nothing of it is copied. */
export const frameLinksSchema = z
  .object({
    script: z.object({ id, blockId: id.max(SCRIPT_BLOCK_ID_LENGTH) }).strict().nullable(),
    taskId: id.nullable(),
    deliverableId: id.nullable(),
    expectedRowVersion: rowVersion,
  })
  .strict();
export const frameTaskSchema = z.object({ expectedRowVersion: rowVersion }).strict();
export const publishStoryboardSchema = z.object({ label: z.string().trim().min(1).max(STORYBOARD_VERSION_LABEL_LENGTH) }).strict();
export const createStoryboardCommentSchema = z.strictObject({
  body: createVideoCommentSchema.shape.body,
  parentId: createVideoCommentSchema.shape.parentId,
  frameId: id.nullable().optional(),
  visibility: commentVisibilitySchema.optional(),
});
export type FrameLinksInput = z.infer<typeof frameLinksSchema>;
export type PublishStoryboardInput = z.infer<typeof publishStoryboardSchema>;
/** A PDF of one published version. A client's own request is made for the client whatever it says. */
export const createStoryboardExportSchema = z
  .object({
    versionId: id,
    layout: z.union([z.literal(1), z.literal(4), z.literal(6)]),
    audience: z.literal("client").optional(),
  })
  .strict();
