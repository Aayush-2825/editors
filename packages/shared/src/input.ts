import { z } from "zod";

/** Trimmed, not empty. Postgres stores no NUL. */
export const text = (max: number) => z.string().trim().min(1).max(max).refine((value) => !value.includes("\0"));
export const id = text(200);

/** People one comment may name. */
export const COMMENT_MENTIONS_LIMIT = 20;
/** People one list of candidates offers. */
export const MENTION_CANDIDATES_LIMIT = 20;
/** Who is named, by id; only those who may see the comment are accepted. */
export const mentionsSchema = z.array(z.string().min(1).max(64)).max(COMMENT_MENTIONS_LIMIT).optional();
