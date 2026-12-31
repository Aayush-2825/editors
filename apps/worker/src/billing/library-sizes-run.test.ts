/** The runner of the library size backfill: writes only when told to by name, and says how much first. */
import { eq, workspaceResources, workspaces } from "@repo/db";
import { createTestDatabase, type TestDatabase } from "@repo/db/testing";
import { createFakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runLibrarySizes } from "./library-sizes-run.js";

let database: TestDatabase;
const storage = createFakeStorage();

beforeAll(async () => {
  database = await createTestDatabase("library_sizes_run");
  await database.migrator.db.insert(workspaces).values({ id: "w", name: "W", slug: "library-run" });
  storage.finalize("workspaces/w/uploads/a/font.zip", { contentLength: 100 });
}, 120_000);
afterAll(async () => database?.drop());

beforeEach(async () => {
  const { db } = database.migrator;
  await db.delete(workspaceResources);
  await db.insert(workspaceResources).values([
    { id: "own", workspaceId: "w", title: "Own", fileName: "font.zip", url: "workspaces/w/uploads/a/font.zip", sizeBytes: 1 },
    { id: "link", workspaceId: "w", title: "Link", fileName: "x.zip", url: "https://files.example.test/x.zip", sizeBytes: 500 },
  ]);
});

const sizes = async () =>
  (await database.migrator.db.select().from(workspaceResources).where(eq(workspaceResources.workspaceId, "w")))
    .map((row) => [row.id, row.sizeBytes])
    .sort();
const UNTOUCHED = [["link", 500], ["own", 1]];
const MEASURED = [["link", 0], ["own", 100]];

/** Runs it, noting what the rows held at the moment each line was printed. */
async function run(argv: string[]) {
  const printed: { line: string; rows: unknown }[] = [];
  const result = await runLibrarySizes(argv, database.runtime.db, storage, async (line) => {
    printed.push({ line, rows: await sizes() });
  });
  return { result, printed, text: printed.map((entry) => entry.line).join("\n") };
}

describe("the library size runner", () => {
  it("writes nothing without --apply, and prints the counts", async () => {
    const { text } = await run([]);
    expect(text).toContain("workspaces to change: 1");
    expect(text).toContain("items to change: 2");
    expect(text).toContain("Dry run: nothing was written.");
    expect(await sizes()).toEqual(UNTOUCHED);
  });

  it.each([["apply"], ["--Apply"], ["--apply=true"], ["-a"], ["--dry-run=false"]])("refuses %s and writes nothing", async (argument) => {
    await expect(run([argument])).rejects.toThrow(/Unknown argument/);
    expect(await sizes()).toEqual(UNTOUCHED);
  });

  it("refuses an unknown argument even beside --apply", async () => {
    await expect(run(["--apply", "--workspace=w"])).rejects.toThrow(/Unknown argument/);
    expect(await sizes()).toEqual(UNTOUCHED);
  });

  it("prints the counts and the old figures before it writes", async () => {
    const { printed } = await run(["--", "--apply"]);
    const counts = printed.find((entry) => entry.line.includes("items to change: 2"));
    const report = printed.find((entry) => entry.line.includes('"fromBytes": 500'));
    expect(counts?.rows).toEqual(UNTOUCHED);
    expect(report?.rows).toEqual(UNTOUCHED);
    expect(printed.at(-1)).toEqual({ line: "Written: 2 items in 1 workspaces.", rows: MEASURED });
    expect(await sizes()).toEqual(MEASURED);
  });
});
