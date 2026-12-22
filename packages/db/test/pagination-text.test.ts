/**
 * The keyset over a name (HUB-PLAN §5.2): cut to 200 characters inside the
 * expression, compared in "C" order, with its own cursor payload. The timestamp
 * payload stays as it was.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  and,
  createRepository,
  InvalidCursorError,
  keyset,
  projectName,
  projects,
  workspaces,
  type ScopedRepository,
} from "../src/index.js";
import { createTempDatabase } from "./temp-database.js";

let database: Awaited<ReturnType<typeof createTempDatabase>>;
let repo: ScopedRepository;

/** In the order a list by name shows them. The long ones share their first 200 characters. */
const ROWS: [id: string, name: string][] = [
  ["a1", "_draft"],
  ["a2", "Alpha"],
  ["a3", "alpha"],
  ["a4", "beta"],
  ["a5", "Beta 2"],
  ["b1", `c${"x".repeat(199)}zzz`],
  ["b2", `c${"x".repeat(199)}aaa`],
  ["c1", "Zed"],
  ["d1", "élan"],
  ["e1", "\u{1F3AC}".repeat(210)],
];
const IDS = ROWS.map(([id]) => id);

beforeAll(async () => {
  database = await createTempDatabase("pagination_text");
  repo = createRepository(database.handle.db).scoped({ workspaceId: "a" });
  await database.handle.db.insert(workspaces).values({ id: "a", name: "A", slug: "a" });
  await repo.insert(projects).values([...ROWS].reverse().map(([id, name]) => ({ id, name })));
}, 60_000);
afterAll(() => database?.drop());

const request = { list: "names", sortBy: projectName, id: projects.id, direction: "asc" as const };

async function page(direction: "asc" | "desc", limit: number, cursor?: string) {
  const keys = keyset({ ...request, direction, limit, cursor });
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
  } while (cursor && ids.length <= ROWS.length);
  return ids;
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const decode = (cursor: string) => JSON.parse(Buffer.from(cursor, "base64url").toString()) as { t: string; id: string; s: string };
const refuses = (cursor: string, over: object = {}) =>
  expect(() => keyset({ ...request, limit: 1, cursor, ...over })).toThrow(InvalidCursorError);

describe("keyset over a name", () => {
  it.each([1, 2, 3, 6, 10, 20])("pages of %i hold every row once, both ways", async (limit) => {
    expect(await walk("asc", limit)).toEqual(IDS);
    expect(await walk("desc", limit)).toEqual([...IDS].reverse());
  });

  it("carries the name it compared, cut to 200 characters, and its scope", async () => {
    expect(decode((await page("asc", 2)).nextCursor!)).toEqual({
      t: "alpha",
      id: "a2",
      s: expect.stringMatching(/^names:project_name:asc:[A-Za-z0-9_-]{43}$/),
    });
    expect([...decode((await page("asc", 6)).nextCursor!).t]).toHaveLength(200);
    // Two hundred characters of four bytes each: the longest cursor there is still works.
    expect(decode((await page("desc", 1)).nextCursor!).t).toBe("\u{1F3AC}".repeat(200));
  });

  it("takes only its own kind of payload", async () => {
    const good = decode((await page("asc", 1)).nextCursor!);
    expect(() => keyset({ ...request, limit: 1, cursor: encode(good) })).not.toThrow();
    const { t, ...rest } = good;
    refuses(encode({ ...rest, k: "2026-05-01T10:00:00.000500Z" }));
    refuses(encode({ ...good, k: t }));
    refuses(encode({ ...good, t: "a\0b" }));
    refuses(encode({ ...good, t: "x".repeat(201) }));
    refuses(encode({ ...good, s: "names:other:asc:x" }));
    refuses(encode(good), { direction: "desc" });
    // A name's payload on a list by date, with the scope of that list.
    const byDate = keyset({ ...request, sortBy: projects.updatedAt, limit: 1 });
    const k = "2026-05-01T10:00:00.000500Z";
    const { nextCursor } = byDate.page([{ cursorKey: k, id: "a1" }, { cursorKey: k, id: "a2" }], (row) => row.id);
    refuses(encode({ id: "a1", s: decode(nextCursor!).s, t: "alpha" }), { sortBy: projects.updatedAt });
  });
});
