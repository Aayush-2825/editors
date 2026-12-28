/**
 * Joining and the DPDP consent are one write: there is no member without the
 * consent on record, and no consent from somebody who did not get in.
 */
import { randomUUID } from "node:crypto";
import { and, auditLogs, consentRecords, eq, invitations, workspaceMembers } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, handle, inviteUser, ownerPool, startHarness, stopHarness } from "../test/fixtures.js";

beforeAll(startHarness, 90_000);
afterAll(stopHarness);

const headers = { origin: "http://localhost:3000" };
const consent = { granted: true, policyVersion: "2026-11" };

/** A verified account with its invitation still pending. */
async function invitee() {
  return inviteUser({ email: `join-${randomUUID()}@starship.test`, name: "Joiner", headers });
}
type Invitee = Awaited<ReturnType<typeof invitee>>;

const accept = (who: Invitee, payload?: object) =>
  app.inject({
    method: "POST",
    url: `/api/v1/invitations/${who.invitationId}/accept`,
    headers: { ...headers, cookie: who.cookie },
    ...(payload ? { payload } : {}),
  });

async function written(who: Invitee) {
  const [invitation] = await handle.db.select().from(invitations).where(eq(invitations.id, who.invitationId));
  return {
    invitation: invitation!.status,
    members: (await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.userId, who.userId))).length,
    consents: await handle.db.select().from(consentRecords).where(eq(consentRecords.userId, who.userId)),
    audits: (
      await handle.db.select().from(auditLogs).where(eq(auditLogs.actorUserId, who.userId))
    ).map((row) => row.action).filter((action) => action === "member.invitation_accepted" || action === "user.consent_recorded").sort(),
  };
}
const NOTHING = { invitation: "pending", members: 0, consents: [], audits: [] };

describe("accepting an invitation", () => {
  it("writes the membership and the consent together", async () => {
    const who = await invitee();
    const response = await accept(who, { consent });
    expect(response.statusCode, response.body).toBe(200);
    const after = await written(who);
    expect(after).toMatchObject({
      invitation: "accepted",
      members: 1,
      consents: [{ workspaceId: "a", consentType: "dpdp_processing", granted: true, policyVersion: "2026-11" }],
      audits: ["member.invitation_accepted", "user.consent_recorded"],
    });
    expect(after.consents).toHaveLength(1);
  });

  it.each([
    ["no body", undefined],
    ["no consent", {}],
    ["a refused consent", { consent: { ...consent, granted: false } }],
    ["no policy version", { consent: { granted: true } }],
  ])("is 400 with %s, and writes nothing", async (_name, payload) => {
    const who = await invitee();
    const response = await accept(who, payload);
    expect(response.statusCode, response.body).toBe(400);
    expect(await written(who)).toEqual(NOTHING);
  });

  it.each([
    ["the consent", "consent_records", "true"],
    ["the membership", "workspace_members", "true"],
    // The last statement of the transaction: both halves are written by then.
    ["the last step", "audit_logs", "NEW.action = 'member.invitation_accepted'"],
  ])("leaves neither when %s cannot be written", async (_name, table, when) => {
    const who = await invitee();
    await ownerPool().query(`CREATE FUNCTION refuse_join() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused by the test'; END $$;
      CREATE TRIGGER refuse_join BEFORE INSERT ON ${table} FOR EACH ROW WHEN (${when}) EXECUTE FUNCTION refuse_join()`);
    try {
      const response = await accept(who, { consent });
      expect(response.statusCode, response.body).toBe(500);
    } finally {
      await ownerPool().query("DROP FUNCTION refuse_join CASCADE");
    }
    expect(await written(who)).toEqual(NOTHING);

    // Nothing was spent: the same invitation is accepted on the next try.
    expect((await accept(who, { consent })).statusCode).toBe(200);
  });

  it("records one consent when the same accept arrives twice", async () => {
    const who = await invitee();
    const answers = await Promise.all([accept(who, { consent }), accept(who, { consent })]);
    expect(answers.map((response) => response.statusCode).sort()).toEqual([200, 409]);
    expect((await written(who)).consents).toHaveLength(1);
  });
});
