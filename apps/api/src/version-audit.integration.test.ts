/**
 * B2c: changing what a client may see or download leaves an audit row, written in
 * the same transaction as the change.
 */
import { auditLogs, eq, versions, workspaces } from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handle, ownerPool } from "../test/fixtures.js";
import { as, ids, startReviewsHarness, stopHarness } from "../test/reviews-harness.js";

beforeAll(async () => {
  await startReviewsHarness();
}, 60_000);
afterAll(async () => {
  await stopHarness();
});
beforeEach(async () => {
  await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
  await handle.db
    .update(versions)
    .set({ processingStatus: "ready", isClientVisible: false, clientDownloadEnabled: false })
    .where(eq(versions.id, "version-a"));
  // Audit rows cannot be deleted, so each test reads only what it added.
  seen = new Set((await all()).map((row) => row.id));
});

const TOGGLES = [
  ["visibility", "isClientVisible", "version.client_visibility_changed"],
  ["download-access", "clientDownloadEnabled", "version.download_access_changed"],
] as const;

const patch = (route: string, field: string, value: boolean) =>
  as("pm", "PATCH", `/videos/versions/version-a/${route}`, { [field]: value });
const all = () => handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, "version-a"));
let seen = new Set<string>();
const rows = async () => (await all()).filter((row) => !seen.has(row.id));
const stored = async () => (await handle.db.select().from(versions).where(eq(versions.id, "version-a")))[0]!;

describe.each(TOGGLES)("PATCH %s", (route, field, action) => {
  it("writes one row per change, with before and after", async () => {
    for (const value of [true, true, false]) {
      const response = await patch(route, field, value);
      expect(response.statusCode, response.body).toBe(200);
    }
    const written = await rows();
    expect(written.map((row) => [row.action, row.targetType, row.actorUserId])).toEqual([
      [action, "version", ids.pm],
      [action, "version", ids.pm],
    ]);
    expect(written.map((row) => row.metadata)).toEqual(
      expect.arrayContaining([
        { before: false, after: true },
        { before: true, after: false },
      ]),
    );
  });

  it("changes nothing when the row cannot be written", async () => {
    await ownerPool().query(`
      CREATE FUNCTION refuse_version_audit() RETURNS trigger LANGUAGE plpgsql
        AS $$ BEGIN IF NEW.action = '${action}' THEN RAISE EXCEPTION 'refused'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER refuse_version_audit BEFORE INSERT ON audit_logs
        FOR EACH ROW EXECUTE FUNCTION refuse_version_audit();
    `);
    try {
      const response = await patch(route, field, true);
      expect(response.statusCode, response.body).toBe(500);
      expect((await stored())[field]).toBe(false);
    } finally {
      await ownerPool().query("DROP TRIGGER refuse_version_audit ON audit_logs; DROP FUNCTION refuse_version_audit();");
    }
  });
});
