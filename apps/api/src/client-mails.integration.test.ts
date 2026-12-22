/**
 * Mails to people outside (B6-PLAN §6): a guest hears of a version once, from the
 * event, and only while what the mail is about still stands. A client contact
 * hears through their seat, as before.
 */
import { randomUUID } from "node:crypto";
import { loadShareTokens } from "@repo/commands";
import {
  deliverables, emailDeliveries, eq, guestIdentities, projectMemberAssignments, outboxEvents, reviewRequestReviewers, shareLinks, versions, workspaceMembers, workspaces,
} from "@repo/db/testing";
import type { OutgoingEmail } from "@repo/events/consumers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inboxOf, runEmail, runInbox } from "../test/consume.js";
import { app, handle } from "../test/fixtures.js";
import { Browser } from "../test/guest-browser.js";
import { as, decide, ids, json, open, startReviewsHarness, stopHarness, versionRow, world } from "../test/reviews-harness.js";

beforeAll(startReviewsHarness, 90_000);
afterAll(stopHarness);

const [GINA, GUS] = ["gina@client.test", "gus@client.test"];
const tokens = loadShareTokens();

async function sent(over: object = {}) {
  const w = await world();
  await handle.db.update(versions).set({ reviewStatus: "internal_approved", isClientVisible: false }).where(eq(versions.id, w.versionId));
  await handle.db.update(deliverables).set({ status: "internal_approved" }).where(eq(deliverables.id, w.deliverableId));
  const { rowVersion } = await versionRow(w.versionId);
  const response = await as("pm", "POST", `/videos/versions/${w.versionId}/send-to-client`, {
    expectedRowVersion: rowVersion, clientUserIds: [ids.client], guestEmails: [GINA, GUS], message: "Between us", ...over,
  });
  expect(response.statusCode, response.body).toBe(201);
  const { reviewRequest, shareLink } = json(response);
  const seats = await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, reviewRequest.id));
  return { ...w, requestId: reviewRequest.id as string, rowVersion: reviewRequest.rowVersion as number, linkId: shareLink.id as string, url: shareLink.url as string, seats };
}
/** Runs the email consumer over the request's events; `fail` refuses those addresses. */
async function mailsOf(requestId: string, fail: string[] = []) {
  const mails: OutgoingEmail[] = [];
  const run = runEmail(handle, [requestId], async (mail) => {
    if (fail.includes(mail.to)) throw new Error("mailbox full");
    mails.push(mail);
    return { messageId: `m-${mail.deliveryId}` };
  });
  await (fail.length > 0 ? run.catch(() => undefined) : run);
  return mails;
}
const rowsOf = (linkId: string) => handle.db.select().from(emailDeliveries).where(eq(emailDeliveries.shareLinkId, linkId));
const STOP = "/api/v1/notifications/unsubscribe";

describe("the mail that a version was sent", () => {
  it("goes once to each guest about their link, and once to the client contact about the portal", async () => {
    const s = await sent();
    const mails = await mailsOf(s.requestId);
    expect(mails.map((mail) => mail.to).sort()).toEqual([GINA, GUS, "client@starship.test"].sort());
    const guest = mails.find((mail) => mail.to === GINA)!;
    expect(guest).toEqual({
      deliveryId: expect.any(String),
      workspaceId: "a",
      userId: null,
      guest: { shareLinkId: s.linkId, tokenKeyId: tokens.currentKeyId, hasPasscode: false },
      to: GINA,
      recipientName: "",
      subject: "Review requested: Hero",
      body: expect.stringMatching(/^.+ asked you to review Hero v1\.$/),
      notificationType: "review_requested",
    });
    expect(mails.find((mail) => mail.userId === ids.client)).toMatchObject({ linkUrl: `/portal/videos/${s.versionId}` });

    expect(await mailsOf(s.requestId)).toEqual([]);
    const rows = await rowsOf(s.linkId);
    expect(rows.map((row) => [row.recipientKind, row.recipient, row.status]).sort()).toEqual([["email", GINA, "sent"], ["email", GUS, "sent"]]);
    // Neither the address of the link nor its token is stored, or handed to the sender in the event.
    const token = s.url.split("/share/")[1]!;
    const stored = [rows, await handle.db.select().from(outboxEvents).where(eq(outboxEvents.aggregateId, s.requestId)), mails];
    expect(JSON.stringify(stored, (_key, value: unknown) => (typeof value === "bigint" ? String(value) : value))).not.toContain(token);
  });

  it("a failed one is tried again alone, and its row says so", async () => {
    const s = await sent({ clientUserIds: [] });
    expect((await mailsOf(s.requestId, [GUS])).map((mail) => mail.to)).toEqual([GINA]);
    expect((await rowsOf(s.linkId)).find((row) => row.recipient === GUS)).toMatchObject({ status: "failed", lastError: "mailbox full" });
    expect((await mailsOf(s.requestId)).map((mail) => mail.to)).toEqual([GUS]);
  });

  it.each<[string, (s: Awaited<ReturnType<typeof sent>>) => Promise<unknown>]>([
    ["the link was revoked", (s) => as("pm", "DELETE", `/share-links/${s.linkId}`, { expectedRowVersion: 0 })],
    ["the link expired", (s) => handle.db.update(shareLinks).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(shareLinks.id, s.linkId))],
    ["the review was cancelled", (s) => as("pm", "POST", `/review-requests/${s.requestId}/cancel`, { expectedRowVersion: s.rowVersion })],
    ["the video was archived", (s) => handle.db.update(deliverables).set({ isArchived: true }).where(eq(deliverables.id, s.deliverableId))],
    ["the seat was taken back", (s) => handle.db.update(reviewRequestReviewers).set({ state: "ineligible" }).where(eq(reviewRequestReviewers.requestId, s.requestId))],
  ])("is not sent when %s before it went", async (_what, undo) => {
    const s = await sent({ clientUserIds: [] });
    await undo(s);
    expect(await mailsOf(s.requestId)).toEqual([]);
    expect((await rowsOf(s.linkId)).filter((row) => row.status === "sent")).toEqual([]);
  });
});

it("no mail goes out of a suspended workspace, to a guest or a client", async () => {
  const s = await sent();
  await handle.db.update(workspaces).set({ status: "suspended" }).where(eq(workspaces.id, "a"));
  try {
    expect(await mailsOf(s.requestId)).toEqual([]);
  } finally {
    await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
  }
});

describe("stop these emails", () => {
  it("asks first, then stops the mails of that address on that link, and nobody else's", async () => {
    const s = await sent({ clientUserIds: [] });
    // Gina reads her first mail while the one to Gus still waits; then both are sent to again.
    const [first] = (await mailsOf(s.requestId, [GUS])).filter((mail) => mail.to === GINA);
    const token = tokens.stopEmailsToken(first!.deliveryId);
    const browser = { accept: "text/html" };
    const page = await app.inject({ method: "GET", url: `${STOP}/${token}`, headers: browser });
    expect([page.statusCode, page.headers["content-type"]]).toEqual([200, "text/html; charset=utf-8"]);
    expect(page.body).toContain('<form method="post">');
    expect(page.body).not.toContain(GINA);
    expect(await handle.db.select().from(guestIdentities).where(eq(guestIdentities.shareLinkId, s.linkId))).toEqual([]);

    // What mail programs send for List-Unsubscribe-Post, in either form, and what the page's button sends.
    const form = { "content-type": "application/x-www-form-urlencoded" };
    const multipart = { "content-type": "multipart/form-data; boundary=x" };
    const part = '--x\r\nContent-Disposition: form-data; name="List-Unsubscribe"\r\n\r\nOne-Click\r\n--x--\r\n';
    for (const [headers, payload] of [[form, "List-Unsubscribe=One-Click"], [multipart, part], [{ ...form, ...browser }, ""]] as const) {
      const stopped = await app.inject({ method: "POST", url: `${STOP}/${token}`, headers, payload });
      expect(stopped.statusCode, stopped.body).toBe(200);
      if ("accept" in headers) expect(stopped.body).toContain("You will not get more emails");
      else expect(json(stopped)).toEqual({ unsubscribed: true });
    }

    await as("pm", "POST", `/review-requests/${s.requestId}/cancel`, { expectedRowVersion: s.rowVersion });
    const again = await as("pm", "POST", `/videos/versions/${s.versionId}/send-to-client`, {
      expectedRowVersion: (await versionRow(s.versionId)).rowVersion, guestEmails: [GINA, GUS],
    });
    expect(json(again).shareLink).toMatchObject({ id: s.linkId, reused: true });
    expect((await mailsOf(json(again).reviewRequest.id)).map((mail) => mail.to)).toEqual([GUS]);
    const hers = (await rowsOf(s.linkId)).filter((row) => row.recipient === GINA).map((row) => [row.status, row.lastError]);
    expect(hers).toEqual(expect.arrayContaining([["sent", null], ["suppressed", "the recipient stopped these emails"]]));
    // The link still opens, and entering it does not start the mails again.
    expect((await new Browser().enter(s.url.split("/share/")[1]!, { name: "Gina", email: GINA })).statusCode).toBe(200);
    const [identity] = await handle.db.select().from(guestIdentities).where(eq(guestIdentities.shareLinkId, s.linkId));
    expect(identity).toMatchObject({ email: GINA, emailsStoppedAt: expect.any(Date), lastSeenAt: expect.any(Date) });
  });

  it("takes only what the server wrote, for a mail to a guest", async () => {
    const s = await sent({ guestEmails: [GINA] });
    await mailsOf(s.requestId);
    const rows = await handle.db.select().from(emailDeliveries).where(eq(emailDeliveries.recipient, ids.client));
    const [gina] = await rowsOf(s.linkId);
    const token = tokens.stopEmailsToken(gina!.id);
    for (const bad of [token.slice(0, -2), tokens.stopEmailsToken(randomUUID()), tokens.stopEmailsToken(rows[0]!.id)]) {
      const refused = await app.inject({ method: "POST", url: `${STOP}/${bad}` });
      expect([refused.statusCode, json(refused).code]).toEqual([404, "INVALID_UNSUBSCRIBE_TOKEN"]);
    }
  });
});

describe("the Inbox of the managers", () => {
  it("tells the PM who approved it, and the owners, that a version can be sent", async () => {
    const [pm] = await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.userId, ids.pm));
    const assignment = { id: randomUUID(), workspaceId: "a", projectId: "project-a", memberId: pm!.id };
    await handle.db.insert(projectMemberAssignments).values(assignment).onConflictDoNothing();
    const w = await world();
    const requestId = await open(w, "editor", { reviewers: [{ userId: ids.pm }] });
    expect((await decide("pm", requestId)).statusCode).toBe(201);
    await runInbox(handle, [requestId]);
    for (const who of [ids.pm, ids.owner]) {
      expect((await inboxOf(handle, who, "send_to_client_ready")).filter((row) => row.targetId === requestId), who).toHaveLength(1);
    }
    // Every other kind still leaves out the person who acted.
    expect((await inboxOf(handle, ids.pm, "review_decided")).filter((row) => row.targetId === requestId)).toEqual([]);
    await handle.db.delete(projectMemberAssignments).where(eq(projectMemberAssignments.id, assignment.id));
  });
});
