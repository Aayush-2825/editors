/** Cursor pagination of list endpoints: `?cursor=&limit=` in, `nextCursor` out. */
import { z } from "zod";

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 100;

/** The cursor is opaque here; `@repo/db` decodes it and answers `INVALID_CURSOR`. */
export const pageQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
});

/** Version comments: the player reads every page for its timeline, so pages are larger. */
export const COMMENT_PAGE_SIZE = 200;

export const commentPageQuerySchema = pageQuerySchema.extend({
  limit: z.coerce.number().int().min(1).max(COMMENT_PAGE_SIZE).default(COMMENT_PAGE_SIZE),
});

/** The payout summary holds two lists, so each has its own cursor; `limit` is for both. */
export const payoutSummaryQuerySchema = z.object({
  editorUserId: z.string().trim().min(1).optional(),
  ledgerCursor: z.string().optional(),
  requestsCursor: z.string().optional(),
  limit: pageQuerySchema.shape.limit,
});

/** Longest cursor accepted; the ones we give are well under it. */
export const MAX_CURSOR_LENGTH = 512;

/**
 * What a cursor carries: the sort key, to the microsecond, and the id of the
 * last row, and the list it was given for. Postgres has no year 0000.
 */
export const cursorPayloadSchema = z.strictObject({
  k: z.string().regex(/^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/),
  id: z.string().min(1).max(200).refine((id) => !id.includes("\0")),
  s: z.string().min(1),
});

/** Characters of a name that a list by name sorts by; the cursor carries as many. */
export const TEXT_SORT_KEY_LENGTH = 200;

/**
 * Longest cursor of a list by name: `TEXT_SORT_KEY_LENGTH` characters of up to six bytes
 * each as JSON, the id and the scope, in base64url.
 */
export const MAX_TEXT_CURSOR_LENGTH = 2048;

/** The payload of a list by name: `t` in place of `k`. */
export const textCursorPayloadSchema = z.strictObject({
  t: z.string().refine((t) => !t.includes("\0") && [...t].length <= TEXT_SORT_KEY_LENGTH),
  id: cursorPayloadSchema.shape.id,
  s: z.string().min(1),
});

export const videoListQuerySchema = pageQuerySchema
  .extend({
    folderName: z.string().min(1).optional(),
    unfiled: z.literal("true").optional(),
    /** Left out, archived and live deliverables are both listed. */
    archived: z.enum(["true", "false"]).optional(),
  })
  .refine((query) => !(query.folderName && query.unfiled), {
    message: "Give folderName or unfiled, not both.",
    path: ["unfiled"],
  });

/** Deliverables of one project the caller may see, whatever the list is filtered to. */
export interface FolderCounts {
  /** Not archived; `all`, `unfiled` and `folders` count only those. */
  all: number;
  unfiled: number;
  archived: number;
  folders: { folderName: string; count: number }[];
}
