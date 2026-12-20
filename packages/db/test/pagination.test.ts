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
  const keys = keyset({ list: "projects", sortBy: projects.updatedAt, id: projects.id, direction, limit, cursor });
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
      s: expect.stringMatching(/^projects:updated_at:asc:[A-Za-z0-9_-]{43}$/),
    });
  });

  it("gives no cursor when the last page is exactly full", async () => {
    expect((await page("asc", 9)).nextCursor).toBeNull();
  });

  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const k = "2026-05-01T10:00:00.000500Z";
  const request = (over: object) => ({
    list: "projects",
    sortBy: projects.updatedAt,
    id: projects.id,
    direction: "asc" as const,
    limit: 1,
    ...over,
  });
  /** What a real cursor of this list carries, to forge from. */
  const real = async () => {
    const { nextCursor } = await page("asc", 1);
    return JSON.parse(Buffer.from(nextCursor!, "base64url").toString()) as { k: string; id: string; s: string };
  };
  const refuses = (cursor: string, over: object = {}) =>
    expect(() => keyset(request({ cursor, ...over }))).toThrow(InvalidCursorError);

  it.each(["", "nonsense", encode(null), encode({ id: "p1" })])("refuses %j", (cursor) => refuses(cursor));

  it.each([
    ["no milliseconds past three", { k: "2026-05-01T10:00:00.000Z" }],
    ["a day that does not exist", { k: "2026-02-30T10:00:00.000000Z" }],
    ["month 13", { k: "2026-13-01T10:00:00.000000Z" }],
    ["year 0000, which Postgres refuses", { k: "0000-05-01T10:00:00.000500Z" }],
    ["year 10000", { k: "10000-05-01T10:00:00.000500Z" }],
    ["an empty id", { id: "" }],
    ["a NUL in the id", { id: "a\0b" }],
    ["a key too many", { extra: 1 }],
    ["another scope", { s: "tasks:updated_at:asc:x" }],
  ])("refuses a payload with %s", async (_why, patch) => refuses(encode({ ...(await real()), k, ...patch })));

  it("accepts the payload it gave, and only as unpadded base64url within 512 characters", async () => {
    const payload = await real();
    const good = encode(payload);
    expect(() => keyset(request({ cursor: good }))).not.toThrow();
    for (const cursor of [`${good}=`, `${good}==`, `${good}!`, `${good} `, `${good}.x`]) refuses(cursor);
    refuses(Buffer.from(JSON.stringify(payload) + " ".repeat(400)).toString("base64url"));
  });

  it("is bound to the list, the sort key, the direction and the filters", async () => {
    const cursor = encode(await real());
    refuses(cursor, { list: "tasks" });
    refuses(cursor, { sortBy: projects.createdAt });
    refuses(cursor, { direction: "desc" });
    refuses(cursor, { filters: { status: "active" } });
    // Order and unset values do not make another list.
    const filtered = keyset(request({ filters: { a: "1", b: "2" } }));
    const { nextCursor } = filtered.page([{ cursorKey: k, id: "p1" }, { cursorKey: k, id: "p2" }], (row) => row.id);
    expect(() =>
      keyset(request({ cursor: nextCursor, filters: { b: "2", c: undefined, a: "1" } })),
    ).not.toThrow();
  });
});
