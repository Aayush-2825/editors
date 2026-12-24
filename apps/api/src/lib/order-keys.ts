import { and, asc, desc, eq, gt, inArray, lt, not, tasks, textId, type ScopedRepository } from "@repo/db";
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
    .orderBy(asc(tasks.position), asc(textId(tasks.id)));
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

/** The cards a drop names: the one it lands under and the one it lands over. `null` is that end of the lane. */
export interface Neighbours {
  readonly afterId: string | null;
  readonly beforeId: string | null;
}

/**
 * The key of a card dropped between two named cards of a lane, or null when the
 * lane is no longer as the caller saw it: a card they name has left it, the two
 * are the other way round, or they name none and the lane has cards.
 *
 * Only cards the caller sees may be named; the key is taken between all of the
 * lane's. Cards that share a key stay ordered by id, so a drop between two of
 * them lands below the group.
 */
export async function orderKeyBetween(
  repo: ScopedRepository,
  input: Neighbours & { statusId: string; taskId: string; visible: ReturnType<typeof and> },
): Promise<string | null> {
  const others = and(eq(tasks.statusId, input.statusId), not(eq(tasks.id, input.taskId)));
  const named = [input.afterId, input.beforeId].filter((id): id is string => id !== null);
  // One card cannot be both the one above and the one below.
  if (input.afterId !== null && input.afterId === input.beforeId) return null;
  const found = named.length
    ? await repo
        .select({ id: tasks.id, position: tasks.position })
        .from(tasks)
        .where(and(others, inArray(tasks.id, named), input.visible))
        .orderBy(asc(tasks.position), asc(textId(tasks.id)))
    : [];
  if (found.length !== new Set(named).size) return null;
  if (named.length === 2 && found[0]!.id !== input.afterId) return null;

  if (named.length === 0) {
    const [seen] = await repo.select({ id: tasks.id }).from(tasks).where(and(others, input.visible)).limit(1);
    return seen ? null : orderKeyAtEnd(repo, input.statusId);
  }

  const after = found.find((row) => row.id === input.afterId);
  const before = found.find((row) => row.id === input.beforeId);
  if (!after) {
    const [above] = await repo
      .select({ position: tasks.position })
      .from(tasks)
      .where(and(others, lt(tasks.position, before!.position)))
      .orderBy(desc(tasks.position))
      .limit(1);
    return generateKeyBetween(above?.position ?? null, before!.position);
  }
  if (before && before.position > after.position) return generateKeyBetween(after.position, before.position);
  const [below] = await repo
    .select({ position: tasks.position })
    .from(tasks)
    .where(and(others, gt(tasks.position, after.position)))
    .orderBy(asc(tasks.position))
    .limit(1);
  return generateKeyBetween(after.position, below?.position ?? null);
}
