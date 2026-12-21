/**
 * The keyset over a named SQL expression (B3d): a sort key that falls back
 * through two nullable columns to an end-of-time value, so undated rows come
 * last. Same promises as over a column: microseconds, ties, scope.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  and,
  createRepository,
  eq,
  InvalidCursorError,
  keyset,
  projects,
  reviewDueAt,
  reviewRequests,
  tasks,
  workflowStatuses,
  workspaces,
  type ScopedRepository,
} from "../src/index.js";
import { createTempDatabase } from "./temp-database.js";

let database: Awaited<ReturnType<typeof createTempDatabase>>;
let repo: ScopedRepository;

beforeAll(async () => {
  database = await createTempDatabase("pagination_expression");
  const { db, pool } = database.handle;
  repo = createRepository(db).scoped({ workspaceId: "a" });
  await db.insert(workspaces).values({ id: "a", name: "A", slug: "a" });
  await repo.insert(projects).values({ id: "p", name: "P" });
  await repo.insert(workflowStatuses).values({ id: "s", label: "S", systemCategory: "backlog" });
  await repo
    .insert(tasks)
    .values(Array.from({ length: 9 }, (_, n) => ({ id: `t${n}`, projectId: "p", statusId: "s", title: `T${n}` })));
  // t0..t5: two rows each on three instants one microsecond apart, inside one
  // millisecond. t6..t8 are undated.
  await pool.query(
    `update tasks set due_at = timestamptz '2026-05-01 10:00:00.000500+00'
       + (substr(id, 2)::int / 2) * interval '1 microsecond'
     where substr(id, 2)::int < 6`,
  );
}, 60_000);
afterAll(() => database?.drop());

const request = { list: "due", sortBy: reviewDueAt, id: tasks.id, direction: "asc" as const };

async function page(direction: "asc" | "desc", limit: number, cursor?: string) {
  const keys = keyset({ ...request, direction, limit, cursor });
  const rows = await repo
    .select({ id: tasks.id, cursorKey: keys.key })
    .from(tasks)
    .leftJoin(reviewRequests, eq(reviewRequests.id, tasks.id))
    .where(and(keys.after))
    .orderBy(...keys.orderBy)
    .limit(keys.fetch);
  return keys.page(rows, (row) => row.id);
}

async function walk(direction: "asc" | "desc", limit: number) {
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const result = await page(direction, limit, cursor);
    ids.push(...result.items.map((row) => row.id));
    cursor = result.nextCursor ?? undefined;
  } while (cursor && ids.length <= 9);
  return ids;
}

const ASCENDING = Array.from({ length: 9 }, (_, n) => `t${n}`);
const decode = (cursor: string) => JSON.parse(Buffer.from(cursor, "base64url").toString()) as { k: string; s: string };

describe("keyset over a named expression", () => {
  it.each([1, 2, 3, 4, 9, 20])("pages of %i hold every row once, both ways", async (limit) => {
    expect(await walk("asc", limit)).toEqual(ASCENDING);
    expect(await walk("desc", limit)).toEqual([...ASCENDING].reverse());
  });

  it("keeps microseconds, and carries the end-of-time key for an undated row", async () => {
    expect(decode((await page("asc", 3)).nextCursor!)).toMatchObject({
      k: "2026-05-01T10:00:00.000501Z",
      s: expect.stringMatching(/^due:review_due:asc:/),
    });
    expect(decode((await page("asc", 7)).nextCursor!).k).toBe("9999-12-31T23:59:59.999999Z");
  });

  it("is bound to the expression's name, the direction and the filters", async () => {
    const cursor = (await page("asc", 1)).nextCursor!;
    const refuses = (over: object) =>
      expect(() => keyset({ ...request, limit: 1, cursor, ...over })).toThrow(InvalidCursorError);
    refuses({ sortBy: { ...reviewDueAt, name: "other" } });
    refuses({ sortBy: tasks.dueAt });
    refuses({ direction: "desc" });
    refuses({ filters: { view: "approved" } });
    refuses({ list: "tasks" });
    expect(() => keyset({ ...request, limit: 1, cursor })).not.toThrow();
  });
});
