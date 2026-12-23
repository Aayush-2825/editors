/**
 * What a client may see or download: each change leaves an audit row, written in
 * the same transaction (B2c), and is made on the copy its maker saw (B6h).
 */
import { auditLogs, eq, versions, workspaces } from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handle, ownerPool } from "../test/fixtures.js";
import { inOrder } from "../test/in-order.js";
import { as, ids, json, startReviewsHarness, stopHarness } from "../test/reviews-harness.js";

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

const patch = async (route: string, field: string, value: boolean, expectedRowVersion?: number) =>
  as("pm", "PATCH", `/videos/versions/version-a/${route}`, { [field]: value, expectedRowVersion: expectedRowVersion ?? (await stored()).rowVersion });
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

  it("needs the version of the copy it was decided on", async () => {
    const response = await as("pm", "PATCH", `/videos/versions/version-a/${route}`, { [field]: true });
    expect([response.statusCode, json(response).code], response.body).toEqual([400, "VALIDATION_ERROR"]);
    expect((await stored())[field]).toBe(false);
  });

  it("answers the new version, and does not move it for a change that is none", async () => {
    const { rowVersion } = await stored();
    const changed = await patch(route, field, true, rowVersion);
    expect(json(changed).version).toMatchObject({ [field]: true, rowVersion: rowVersion + 1 });
    const none = await patch(route, field, true, rowVersion + 1);
    expect(json(none).version).toMatchObject({ [field]: true, rowVersion: rowVersion + 1 });
    expect((await stored()).rowVersion).toBe(rowVersion + 1);
  });

  it("refuses an old copy, with the current one", async () => {
    const { rowVersion } = await stored();
    await patch(route, field, true, rowVersion);
    for (const value of [true, false]) {
      const stale = await patch(route, field, value, rowVersion);
      expect([stale.statusCode, json(stale).code], stale.body).toEqual([409, "STALE_RESOURCE"]);
      expect(json(stale).current).toMatchObject({ id: "version-a", [field]: true, rowVersion: rowVersion + 1 });
    }
    expect(await rows()).toHaveLength(1);
  });

  it.each([["on", true], ["off", false]])("two people switching from one copy, %s first: only the first applies", async (_first, value) => {
    await handle.db.update(versions).set({ [field]: !value }).where(eq(versions.id, "version-a"));
    const { rowVersion } = await stored();
    const [first, second] = await inOrder({ table: "versions", id: "version-a" }, () => patch(route, field, value, rowVersion), () => patch(route, field, !value, rowVersion));
    expect([first.statusCode, second.statusCode, json(second).code]).toEqual([200, 409, "STALE_RESOURCE"]);
    expect((await stored())[field]).toBe(value);
    expect(await rows()).toHaveLength(1);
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
