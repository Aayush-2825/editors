/** The race tests' helper: it sees a statement wait, and fails when none does. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { waitForLockWaits, workspaces } from "../src/testing.js";
import { createTempDatabase } from "./temp-database.js";

let database: Awaited<ReturnType<typeof createTempDatabase>>;
beforeAll(async () => {
  database = await createTempDatabase("lock_waits");
  await database.handle.db.insert(workspaces).values({ id: "a", name: "A", slug: "a" });
}, 60_000);
afterAll(() => database?.drop());

describe("waitForLockWaits", () => {
  it("throws when nothing waits, instead of letting the test go on", async () => {
    await expect(waitForLockWaits(database.handle.pool, 1, 100)).rejects.toThrow("Expected 1 statements waiting on a lock, saw 0.");
  });

  it("returns once the statement waits", async () => {
    const { pool } = database.handle;
    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM workspaces WHERE id = 'a' FOR UPDATE");
      const waiting = pool.query("SELECT 1 FROM workspaces WHERE id = 'a' FOR UPDATE");
      await expect(waitForLockWaits(pool, 1)).resolves.toBeUndefined();
      await expect(waitForLockWaits(pool, 2, 100)).rejects.toThrow("saw 1");
      await holder.query("COMMIT");
      await waiting;
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
  });
});
