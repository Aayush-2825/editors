/** The cursor helper against real timestamps: ties, microseconds, bad cursors. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  and,
  createRepository,
  InvalidCursorError,
  keyset,
  projects,
  workspaces,
  type ScopedRepository,
} from "../src/index.js";
import { createTempDatabase } from "./temp-database.js";

let database: Awaited<ReturnType<typeof createTempDatabase>>;
let repo: ScopedRepository;

beforeAll(async () => {
  database = await createTempDatabase("pagination");
  const { db } = database.handle;
  repo = createRepository(db).scoped({ workspaceId: "a" });
  await db.insert(workspaces).values({ id: "a", name: "A", slug: "a" });
  await repo.insert(projects).values(Array.from({ length: 9 }, (_, n) => ({ id: `p${n}`, name: `P${n}` })));
  // Three rows each on three instants one microsecond apart, inside one millisecond.
  await database.handle.pool.query(
    `update projects set updated_at = timestamptz '2026-05-01 10:00:00.000500+00'
       + (substr(id, 2)::int / 3) * interval '1 microsecond'`,
  );
}, 60_000);
afterAll(() => database?.drop());

async function page(direction: "asc" | "desc", limit: number, cursor?: string) {
  const keys = keyset({ sortBy: projects.updatedAt, id: projects.id, direction, limit, cursor });
  const rows = await repo
    .select({ id: projects.id, cursorKey: keys.key })
    .from(projects)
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

const ASCENDING = Array.from({ length: 9 }, (_, n) => `p${n}`);

describe("keyset", () => {
  it.each([1, 2, 3, 4, 9, 20])("pages of %i hold every row once, both ways", async (limit) => {
    expect(await walk("asc", limit)).toEqual(ASCENDING);
    expect(await walk("desc", limit)).toEqual([...ASCENDING].reverse());
  });

  it("the cursor keeps microseconds and nothing but the sort keys", async () => {
    const { nextCursor } = await page("asc", 4);
    expect(JSON.parse(Buffer.from(nextCursor!, "base64url").toString())).toEqual({
      k: "2026-05-01T10:00:00.000501Z",
      id: "p3",
    });
  });

  it("gives no cursor when the last page is exactly full", async () => {
    expect((await page("asc", 9)).nextCursor).toBeNull();
  });

  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const k = "2026-05-01T10:00:00.000500Z";

  it.each([
    "",
    "nonsense",
    encode(null),
    encode({ id: "p1" }),
    encode({ k: "2026-05-01T10:00:00.000Z", id: "p1" }),
    encode({ k: "2026-02-30T10:00:00.000000Z", id: "p1" }),
    encode({ k: "2026-13-01T10:00:00.000000Z", id: "p1" }),
    encode({ k, id: "" }),
    encode({ k, id: "a\0b" }),
  ])("refuses %j", (cursor) => {
    expect(() =>
      keyset({ sortBy: projects.updatedAt, id: projects.id, direction: "asc", limit: 1, cursor }),
    ).toThrow(InvalidCursorError);
  });
});
