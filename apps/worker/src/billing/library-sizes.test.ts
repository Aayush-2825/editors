/** The one-off correction of library sizes: dry first, the same twice (BILLING-AUTOMATION-PLAN §2.3). */
import { eq, workspaceResources, workspaces } from "@repo/db";
import { createTestDatabase, type TestDatabase } from "@repo/db/testing";
import { createFakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { backfillLibrarySizes } from "./library-sizes.js";

let database: TestDatabase;
const storage = createFakeStorage();

beforeAll(async () => {
  database = await createTestDatabase("library_sizes");
  const { db } = database.migrator;
  await db.insert(workspaces).values({ id: "w", name: "W", slug: "library-w" });
  storage.finalize("workspaces/w/uploads/a/font.zip", { contentLength: 100 });
  await db.insert(workspaceResources).values([
    { id: "own", workspaceId: "w", title: "Own", fileName: "font.zip", url: "workspaces/w/uploads/a/font.zip", sizeBytes: 1 },
    { id: "link", workspaceId: "w", title: "Link", fileName: "x.zip", url: "https://files.example.test/x.zip", sizeBytes: 500 },
  ]);
}, 120_000);
afterAll(async () => database?.drop());

const sizes = async () =>
  (await database.migrator.db.select().from(workspaceResources).where(eq(workspaceResources.workspaceId, "w")))
    .map((row) => [row.id, row.sizeBytes])
    .sort();

describe("the library size backfill", () => {
  it("only lists when dry, writes when told to, and then finds nothing left", async () => {
    const dry = await backfillLibrarySizes(database.runtime.db, storage, { apply: false });
    expect(dry).toMatchObject({ applied: false, failed: [], workspaces: [{ workspaceId: "w", beforeBytes: 501, afterBytes: 100, levels: null }] });
    expect(dry.workspaces[0]!.changed).toHaveLength(2);
    expect(await sizes()).toEqual([["link", 500], ["own", 1]]);

    await backfillLibrarySizes(database.runtime.db, storage, { apply: true });
    expect(await sizes()).toEqual([["link", 0], ["own", 100]]);
    expect((await backfillLibrarySizes(database.runtime.db, storage, { apply: true })).workspaces).toEqual([]);
  });
});
