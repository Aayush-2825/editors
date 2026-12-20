/** Cursor pagination of list endpoints: `?cursor=&limit=` in, `nextCursor` out. */
import { z } from "zod";

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 100;

/** The cursor is opaque here; `@repo/db` decodes it and answers `INVALID_CURSOR`. */
export const pageQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
});

/** What a cursor carries: the sort key, to the microsecond, and the id of the last row. */
export const cursorPayloadSchema = z.object({
  k: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/),
  id: z.string().min(1).max(200).refine((id) => !id.includes("\0")),
});

export const videoListQuerySchema = pageQuerySchema.extend({
  folderName: z.string().min(1).optional(),
  unfiled: z.enum(["true", "false"]).optional(),
  /** Left out, archived and live deliverables are both listed. */
  archived: z.enum(["true", "false"]).optional(),
});

/** Deliverables of one project the caller may see, whatever the list is filtered to. */
export interface FolderCounts {
  /** Not archived; `all`, `unfiled` and `folders` count only those. */
  all: number;
  unfiled: number;
  archived: number;
  folders: { folderName: string; count: number }[];
}
