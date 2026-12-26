/**
 * F8: every original handed to someone outside is written down as they are allowed
 * it, for each route that hands one out, and its address does not live long.
 */
import { and, auditLogs, deliverables, eq, generateId, guestIdentities, versions } from "@repo/db/testing";
import { createFakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handle, ownerPool } from "../test/fixtures.js";
import { Browser, makeLink } from "../test/guest-browser.js";
import { as, ids, json, startReviewsHarnessWith, stopHarness, world } from "../test/reviews-harness.js";

const storage = createFakeStorage();
/** How long each address signed since the last test lives. */
const signed: Array<Parameters<typeof storage.presignGetObject>[1]> = [];
const sign = storage.presignGetObject.bind(storage);
storage.presignGetObject = async (key, ttl, name) => (signed.push(ttl), sign(key, ttl, name));

beforeAll(() => startReviewsHarnessWith(storage), 90_000);
afterAll(stopHarness);
beforeEach(() => void signed.splice(0));

const ACTION = "asset.download_authorized";
const rowsOf = (versionId: string) => handle.db.select().from(auditLogs).where(and(eq(auditLogs.action, ACTION), eq(auditLogs.targetId, versionId)));
const allRows = async () => (await handle.db.select().from(auditLogs).where(eq(auditLogs.action, ACTION))).length;

/** A cut the client may keep, in a folder of its own. */
async function kept(folderName = `F-${generateId().slice(0, 8)}`, clientDownloadEnabled = true) {
  const w = await world();
  await handle.db.update(versions).set({ clientDownloadEnabled, originalKey: "workspaces/a/uploads/x/original" }).where(eq(versions.id, w.versionId));
  await handle.db.update(deliverables).set({ folderName }).where(eq(deliverables.id, w.deliverableId));
  return { ...w, folderName };
}
const folder = (name: string) => `/projects/project-a/folders/download?folderName=${encodeURIComponent(name)}`;

describe("an original handed to a client", () => {
  it("from the version: one row naming them, before an address of five minutes", async () => {
    const w = await kept();
    const response = await as("client", "GET", `/videos/versions/${w.versionId}/download`);
    expect([response.statusCode, json(response)]).toEqual([200, { downloadUrl: expect.stringContaining("storage.test") }]);
    expect(signed).toEqual([300]);
    expect(await rowsOf(w.versionId)).toMatchObject([{
      workspaceId: "a", actorUserId: ids.client, targetType: "version", ipAddress: expect.any(String), metadata: { deliverableId: w.deliverableId, from: "version" },
    }]);
  });

  it("from a folder: one row for each file it answered, none for those it left out", async () => {
    const w = await kept();
    const [second, refused] = [await kept(w.folderName), await kept(w.folderName, false)];
    const response = await as("client", "GET", folder(w.folderName));
    expect(json(response).files.map((file: { versionId: string }) => file.versionId).sort()).toEqual([w.versionId, second.versionId].sort());
    expect(signed).toEqual([300, 300]);
    for (const { versionId, deliverableId } of [w, second]) {
      expect(await rowsOf(versionId)).toMatchObject([{ actorUserId: ids.client, metadata: { deliverableId, from: "folder" } }]);
    }
    expect(await rowsOf(refused.versionId)).toEqual([]);
  });

  it("writes nothing for a refusal or an empty folder", async () => {
    const w = await kept(undefined, false);
    const before = await allRows();
    expect((await as("client", "GET", `/videos/versions/${w.versionId}/download`)).statusCode).toBe(403);
    expect((await as("client2", "GET", `/videos/versions/${w.versionId}/download`)).statusCode).toBe(404);
    expect(json(await as("client", "GET", folder("Nothing")))).toEqual({ files: [] });
    expect([await allRows(), signed]).toEqual([before, []]);
  });

  it("gives no address when the row cannot be written", async () => {
    const w = await kept();
    await ownerPool().query(`ALTER TABLE audit_logs ADD CONSTRAINT no_download CHECK (action <> '${ACTION}') NOT VALID`);
    try {
      for (const url of [`/videos/versions/${w.versionId}/download`, folder(w.folderName)]) {
        const response = await as("client", "GET", url);
        expect([response.statusCode, response.body.includes("storage.test")]).toEqual([500, false]);
      }
    } finally {
      await ownerPool().query("ALTER TABLE audit_logs DROP CONSTRAINT no_download");
    }
  });
});

describe("an original handed to a guest", () => {
  const download = (browser: Browser, token: string, versionId: string) => browser.send("GET", `/api/v1/share/${token}/versions/${versionId}/download`);

  it("names the link, and the guest once they gave a name", async () => {
    const w = await kept();
    const link = await makeLink({ deliverableId: w.deliverableId, canDownload: true });
    const browser = new Browser();
    expect((await download(browser, link.token, w.versionId)).statusCode).toBe(200);
    expect((await browser.enter(link.token, { name: "Gina", email: "gina@client.test" })).statusCode).toBe(200);
    expect((await download(browser, link.token, w.versionId)).statusCode).toBe(200);
    const [gina] = await handle.db.select().from(guestIdentities).where(eq(guestIdentities.shareLinkId, link.id));
    const rows = (await rowsOf(w.versionId)).sort((a, b) => +a.createdAt - +b.createdAt);
    const metadata = { deliverableId: w.deliverableId, from: "share_link", shareLinkId: link.id };
    expect(rows.map((row) => [row.actorUserId, row.metadata])).toEqual([
      [null, { ...metadata, guestIdentityId: null, actor: { kind: "guest", id: null } }],
      [null, { ...metadata, guestIdentityId: gina!.id, actor: { kind: "guest", id: gina!.id } }],
    ]);
    expect(JSON.stringify(rows)).not.toContain("gina@");
    expect(signed).toEqual([300, 300]);
  });

  it("writes nothing when the link does not allow it", async () => {
    const w = await kept();
    const link = await makeLink({ deliverableId: w.deliverableId, canDownload: false });
    expect((await download(new Browser(), link.token, w.versionId)).statusCode).toBe(403);
    expect([await rowsOf(w.versionId), signed]).toEqual([[], []]);
  });
});

it("the studio's own downloads are as before", async () => {
  const w = await kept();
  expect((await as("editor", "GET", `/videos/versions/${w.versionId}/download`)).statusCode).toBe(200);
  expect(json(await as("pm", "GET", folder(w.folderName))).files).toHaveLength(1);
  expect([await rowsOf(w.versionId), signed]).toEqual([[], [900, 900]]);
});
