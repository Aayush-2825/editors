/** A consent names a workspace only for somebody who is in it, on both of its routes. */
import { and, auditLogs, consentRecords, eq, users, workspaceMembers, workspaces } from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app, cookie, handle, ownerPool, startHarness, stopHarness } from "../test/fixtures.js";

const PAYLOAD = { consentType: "dpdp_processing", granted: true, policyVersion: "2026-11" };
const REFUSED = { code: "FORBIDDEN", message: "You do not have access to this workspace." };

const record = (url: string, headers: Record<string, string>) =>
  app.inject({ method: "POST", url, headers: { cookie, origin: "http://localhost:3000", ...headers }, payload: PAYLOAD });
/** Every consent and consent entry there is, of whichever workspace. */
const written = async () => {
  const consents = await handle.db.select({ workspaceId: consentRecords.workspaceId }).from(consentRecords);
  const entries = await handle.db.select({ workspaceId: auditLogs.workspaceId }).from(auditLogs).where(eq(auditLogs.action, "user.consent_recorded"));
  return { consents: consents.map((row) => row.workspaceId), entries: entries.map((row) => row.workspaceId) };
};

beforeAll(startHarness);
afterAll(stopHarness);
beforeEach(async () => {
  await ownerPool().query("DELETE FROM consent_records");
  await ownerPool().query("DELETE FROM audit_logs WHERE action = 'user.consent_recorded'");
});

describe.each(["/api/v1/me/consents", "/api/v1/me/consent"])("POST %s", (url) => {
  it.each([
    ["the header", { "x-workspace-slug": "studio-b" }],
    ["the header, in capitals", { "x-workspace-slug": " STUDIO-B " }],
    ["the host", { host: "studio-b.localhost:4000" }],
    ["the origin", { origin: "http://studio-b.localhost:3000" }],
  ])("somebody else's workspace, named by %s: refused, nothing written, nothing told", async (_label, headers) => {
    const response = await record(url, headers);
    expect(response.statusCode, response.body).toBe(403);
    expect(response.json()).toEqual(REFUSED);
    expect(await written()).toEqual({ consents: [], entries: [] });
  });

  it("a workspace that does not exist gets the very same answer", async () => {
    const response = await record(url, { "x-workspace-slug": "studio-nowhere" });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual(REFUSED);
    expect(await written()).toEqual({ consents: [], entries: [] });
  });

  it("one's own workspace is written down with it", async () => {
    const response = await record(url, { "x-workspace-slug": "studio-a" });
    expect(response.statusCode, response.body).toBe(201);
    expect(response.json()).toMatchObject({ consent: { workspaceId: "a", granted: true } });
    expect(await written()).toEqual({ consents: ["a"], entries: ["a"] });
  });

  it("with no workspace named it is the person's alone", async () => {
    const response = await record(url, {});
    expect(response.statusCode, response.body).toBe(201);
    expect(await written()).toEqual({ consents: [null], entries: [null] });
  });
});

describe("a membership that ended", () => {
  it("no longer names the workspace", async () => {
    const [owner] = await handle.db.select({ id: users.id }).from(users).where(eq(users.email, "maya@starship.test"));
    await handle.db.insert(workspaces).values({ id: "c", name: "Left", slug: "studio-c" });
    await handle.db.insert(workspaceMembers).values({ id: "member-c", workspaceId: "c", userId: owner!.id, role: "editor" });
    expect((await record("/api/v1/me/consents", { "x-workspace-slug": "studio-c" })).statusCode).toBe(201);
    await handle.db.delete(workspaceMembers).where(and(eq(workspaceMembers.id, "member-c"), eq(workspaceMembers.workspaceId, "c")));
    expect((await record("/api/v1/me/consents", { "x-workspace-slug": "studio-c" })).statusCode).toBe(403);
  });
});
