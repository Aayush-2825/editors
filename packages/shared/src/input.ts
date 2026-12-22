import { z } from "zod";

/** Trimmed, not empty. Postgres stores no NUL. */
export const text = (max: number) => z.string().trim().min(1).max(max).refine((value) => !value.includes("\0"));
export const id = text(200);
