import { asc, desc, eq, tasks, type ScopedRepository } from "@repo/db";
import { generateKeyBetween } from "fractional-indexing";

/**
 * Kanban order is a fractional-indexing key per (workspace, status) column. The
 * API still takes a 0-based index in the column; this turns it into a key.
 * Returns `current` when the task already sits at that index.
 */
export async function orderKeyAtIndex(
  repo: ScopedRepository,
  input: { statusId: string; taskId: string; index: number; current?: string },
): Promise<string> {
  const rows = await repo
    .select({ id: tasks.id, position: tasks.position })
    .from(tasks)
    .where(eq(tasks.statusId, input.statusId))
    .orderBy(asc(tasks.position), desc(tasks.updatedAt));
  const keys = rows.filter((row) => row.id !== input.taskId).map((row) => row.position);

  const index = Math.min(input.index, keys.length);
  const lower = keys[index - 1] ?? null;
  // Concurrent inserts can leave equal keys; the upper bound must be strictly greater.
  const upper = keys.slice(index).find((key) => lower === null || key > lower) ?? null;

  const { current } = input;
  if (current && (lower === null || current > lower) && (upper === null || current < upper)) {
    return current;
  }
  return generateKeyBetween(lower, upper);
}

/** A key after every task in the column. */
export async function orderKeyAtEnd(repo: ScopedRepository, statusId: string): Promise<string> {
  const [last] = await repo
    .select({ position: tasks.position })
    .from(tasks)
    .where(eq(tasks.statusId, statusId))
    .orderBy(desc(tasks.position))
    .limit(1);
  return generateKeyBetween(last?.position ?? null, null);
}
