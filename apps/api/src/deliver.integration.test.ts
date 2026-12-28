/**
 * F8: a finally approved video is delivered. Its task follows once all its videos
 * are, the client hears of it, and reopening the task takes it back.
 */
import { randomUUID } from "node:crypto";
import {
  and, auditLogs, clientProjectAccess, deliverables, desc, editorLedgerEntries, eq, generateId, guestIdentities, outboxEvents, reviewDecisions, reviewRequestReviewers, reviewRequests, shareLinks, tasks, uploadSessions, versions, workflowStatuses, workspaces,
} from "@repo/db/testing";
import type { OutgoingEmail } from "@repo/events/consumers";
import { createFakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inboxOf, runEmail, runInbox } from "../test/consume.js";
import { app, guestCodes, handle } from "../test/fixtures.js";
import { Browser } from "../test/guest-browser.js";
import { inOrder } from "../test/in-order.js";
import { as, category, deliverableRow, HEADERS, ids, json, startReviewsHarnessWith, stopHarness, world, type Who } from "../test/reviews-harness.js";

const storage = createFakeStorage();
beforeAll(async () => {
  await startReviewsHarnessWith(storage);
  await handle.db.insert(workflowStatuses).values({ id: "status-a-delivered", workspaceId: "a", label: "delivered", systemCategory: "delivered", position: 9 });
}, 90_000);
afterAll(stopHarness);

const status = (name: string) => `status-a-${name}`;
const taskRow = async (id: string) => (await handle.db.select().from(tasks).where(eq(tasks.id, id)))[0]!;
const setTask = (id: string, name: string) => handle.db.update(tasks).set({ statusId: status(name) }).where(eq(tasks.id, id));
const codeOf = (response: { statusCode: number; body: string }) => [response.statusCode, (JSON.parse(response.body) as { code?: string }).code];

/** A cut the client finally approved, on its approved task. */
async function approved() {
  const w = await world();
  await handle.db.update(versions).set({ reviewStatus: "approved" }).where(eq(versions.id, w.versionId));
  await handle.db.update(deliverables).set({ status: "approved" }).where(eq(deliverables.id, w.deliverableId));
  await setTask(w.taskId, "approved");
  return w;
}
/** Another approved video of the same task. */
async function sibling(taskId: string, over: Partial<typeof deliverables.$inferInsert> = {}, reviewStatus: "approved" | "draft" = "approved") {
  const [deliverableId, versionId] = [generateId(), generateId()];
  await handle.db.insert(deliverables).values({ id: deliverableId, workspaceId: "a", projectId: "project-a", taskId, name: "Teaser", status: reviewStatus, ...over });
  await handle.db.insert(versions).values({
    id: versionId, workspaceId: "a", deliverableId, versionNumber: 1, originalKey: "a/teaser.mp4", uploadedBy: ids.editor, processingStatus: "ready", isClientVisible: true, reviewStatus,
  });
  await handle.db.update(deliverables).set({ currentVersionId: versionId }).where(eq(deliverables.id, deliverableId));
  return { taskId, deliverableId, versionId };
}
const deliver = async (id: string, who: Who = "pm", expectedRowVersion?: number) =>
  as(who, "POST", `/deliverables/${id}/deliver`, { expectedRowVersion: expectedRowVersion ?? (await deliverableRow(id)).rowVersion });
const move = (taskId: string, name: string, expectedRowVersion: number, reason?: string) =>
  as("pm", "POST", `/tasks/${taskId}/transition`, { toStatusId: status(name), expectedRowVersion, ...(reason ? { reason } : {}) });
const reopen = async (taskId: string) => move(taskId, "in_progress", (await taskRow(taskId)).rowVersion, "Wrong music");

const auditsOf = (targetId: string) =>
  handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, targetId)).orderBy(desc(auditLogs.createdAt));
const eventsOf = (deliverableId: string) =>
  handle.db.select().from(outboxEvents).where(and(eq(outboxEvents.type, "deliverable.delivered"), eq(outboxEvents.aggregateId, deliverableId)));

describe("deliver", () => {
  it.each(["pm", "owner"] as const)("by the %s stamps the video and moves its task", async (who) => {
    const w = await approved();
    const before = await deliverableRow(w.deliverableId);
    const response = await deliver(w.deliverableId, who);
    expect(response.statusCode, response.body).toBe(200);
    const after = await deliverableRow(w.deliverableId);
    expect(after).toMatchObject({ status: "approved", deliveredAt: expect.any(Date), rowVersion: before.rowVersion + 1 });
    expect(json(response)).toMatchObject({
      asset: { id: w.deliverableId, isArchived: false, rowVersion: after.rowVersion, deliveredAt: after.deliveredAt!.toISOString() },
      task: { id: w.taskId, category: "delivered", rowVersion: (await taskRow(w.taskId)).rowVersion },
    });
    expect(await category(w.taskId)).toBe("delivered");
    expect((await auditsOf(w.deliverableId)).map((row) => [row.action, row.actorUserId])).toEqual([["deliverable.delivered", ids[who]]]);
    const [moved] = await auditsOf(w.taskId);
    expect(moved).toMatchObject({ action: "task.moved", actorUserId: ids[who], metadata: { command: "deliver", fromCategory: "approved", toCategory: "delivered", cause: "deliverable_delivered" } });
    const events = await eventsOf(w.deliverableId);
    expect(events.map((row) => row.payload)).toEqual([{ deliverableId: w.deliverableId, projectId: "project-a" }]);
    expect(events[0]).toMatchObject({ actor: { kind: "member", id: ids[who] }, aggregateSeq: after.eventSeq });
  });

  it("is refused to everyone else, as they see the video", async () => {
    const w = await approved();
    for (const [who, expected] of [["editor", 403], ["writer", 404], ["editor2", 404], ["client", 403], ["client2", 404]] as const) {
      expect((await deliver(w.deliverableId, who)).statusCode, who).toBe(expected);
    }
    expect((await deliver("asset-b", "pm", 0)).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/api/v1/workspace/deliverables/${w.deliverableId}/deliver`, headers: HEADERS, payload: { expectedRowVersion: 0 } })).statusCode).toBe(401);
    await handle.db.update(workspaces).set({ status: "read_only" }).where(eq(workspaces.id, "a"));
    try {
      const refused = await deliver(w.deliverableId);
      expect([refused.statusCode, json(refused).reason]).toEqual([403, "read_only"]);
    } finally {
      await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
    }
    expect((await deliverableRow(w.deliverableId)).deliveredAt).toBeNull();
    expect(await eventsOf(w.deliverableId)).toEqual([]);
  });

  it.each<[string, (w: Awaited<ReturnType<typeof approved>>) => Promise<unknown>]>([
    ["is not approved", (w) => handle.db.update(deliverables).set({ status: "internal_approved" }).where(eq(deliverables.id, w.deliverableId))],
    ["is delivered already", (w) => handle.db.update(deliverables).set({ deliveredAt: new Date() }).where(eq(deliverables.id, w.deliverableId))],
    ["is archived", (w) => handle.db.update(deliverables).set({ isArchived: true }).where(eq(deliverables.id, w.deliverableId))],
    ["has a newer version on its way", (w) =>
      handle.db.insert(versions).values({ id: generateId(), workspaceId: "a", deliverableId: w.deliverableId, versionNumber: 2, originalKey: "a/2.mp4", uploadedBy: ids.editor, processingStatus: "processing" })],
  ])("is refused when the video %s; an old copy hears that first", async (_state, change) => {
    const w = await approved();
    await change(w);
    const row = await deliverableRow(w.deliverableId);
    const stale = await deliver(w.deliverableId, "pm", row.rowVersion + 1);
    expect(codeOf(stale)).toEqual([409, "STALE_RESOURCE"]);
    expect(json(stale).current).toMatchObject({ id: w.deliverableId, rowVersion: row.rowVersion, deliveredAt: row.deliveredAt?.toISOString() ?? null });
    expect(codeOf(await deliver(w.deliverableId))).toEqual([409, "INVALID_TRANSITION"]);
    expect(await deliverableRow(w.deliverableId)).toEqual(row);
    expect([await category(w.taskId), await auditsOf(w.deliverableId), await eventsOf(w.deliverableId)]).toEqual(["approved", [], []]);
  });

  it("a newer version that failed does not hold it up", async () => {
    const w = await approved();
    await handle.db.insert(versions).values({ id: generateId(), workspaceId: "a", deliverableId: w.deliverableId, versionNumber: 2, originalKey: "a/2.mp4", uploadedBy: ids.editor, processingStatus: "failed" });
    expect((await deliver(w.deliverableId)).statusCode).toBe(200);
  });

  it("moves the task with the last of its videos, not counting archived ones", async () => {
    const w = await approved();
    const second = await sibling(w.taskId);
    await sibling(w.taskId, { isArchived: true }, "draft");
    expect(json(await deliver(w.deliverableId)).task).toMatchObject({ category: "approved" });
    expect(json(await deliver(second.deliverableId)).task).toMatchObject({ category: "delivered" });
  });

  it("leaves a task in review where another video still is", async () => {
    const w = await approved();
    await sibling(w.taskId, {}, "draft");
    await setTask(w.taskId, "in_progress");
    expect(json(await deliver(w.deliverableId)).task).toMatchObject({ category: "in_progress" });
  });

  it("delivers a video with no task", async () => {
    const w = await approved();
    await handle.db.update(deliverables).set({ taskId: null }).where(eq(deliverables.id, w.deliverableId));
    const response = await deliver(w.deliverableId);
    expect([response.statusCode, json(response).task]).toEqual([200, null]);
  });

  it("takes no version until the task is reopened, and pays nobody twice", async () => {
    const w = await approved();
    expect((await deliver(w.deliverableId)).statusCode).toBe(200);
    const earnings = await handle.db.select().from(editorLedgerEntries).where(eq(editorLedgerEntries.taskId, w.taskId));
    expect(codeOf(await upload(w.deliverableId))).toEqual([409, "DELIVERABLE_DELIVERED"]);

    const { rowVersion } = await deliverableRow(w.deliverableId);
    expect((await reopen(w.taskId)).statusCode).toBe(200);
    expect(await deliverableRow(w.deliverableId)).toMatchObject({ deliveredAt: null, rowVersion: rowVersion + 1 });
    expect((await auditsOf(w.deliverableId))[0]).toMatchObject({ action: "deliverable.reopened", actorUserId: ids.pm, metadata: { taskId: w.taskId, reason: "Wrong music" } });
    expect((await upload(w.deliverableId)).statusCode).toBe(201);

    // Nothing changed after all: it is delivered again, and its task with it.
    expect(json(await deliver(w.deliverableId)).task).toMatchObject({ category: "delivered" });
    expect(await handle.db.select().from(editorLedgerEntries).where(eq(editorLedgerEntries.taskId, w.taskId))).toEqual(earnings);
  });

  it("no other move of a task takes a delivery back", async () => {
    const w = await approved();
    const second = await sibling(w.taskId);
    await deliver(w.deliverableId);
    // The whole task is delivered from the board, with a video that was not.
    expect((await move(w.taskId, "delivered", (await taskRow(w.taskId)).rowVersion)).statusCode).toBe(200);
    expect((await deliverableRow(w.deliverableId)).deliveredAt).not.toBeNull();
    // Refused without a reason: nothing is taken back.
    expect((await move(w.taskId, "in_progress", (await taskRow(w.taskId)).rowVersion)).statusCode).toBe(409);
    expect((await deliverableRow(w.deliverableId)).deliveredAt).not.toBeNull();
    // Only the delivered one is changed by reopening.
    const untouched = await deliverableRow(second.deliverableId);
    expect((await reopen(w.taskId)).statusCode).toBe(200);
    expect(await deliverableRow(second.deliverableId)).toEqual(untouched);
  });
});

const upload = (targetDeliverableId: string) =>
  as("editor", "POST", "/uploads", { intent: "new_version", projectId: "project-a", targetDeliverableId, fileName: "hero-2.mp4", size: 1000, mime: "video/mp4" });

describe("two at once", () => {
  it("two deliveries of one copy: one wins, one event", async () => {
    const w = await approved();
    const { rowVersion } = await deliverableRow(w.deliverableId);
    const [first, second] = await inOrder({ table: "deliverables", id: w.deliverableId }, () => deliver(w.deliverableId, "pm", rowVersion), () => deliver(w.deliverableId, "owner", rowVersion));
    expect([first.statusCode, codeOf(second)]).toEqual([200, [409, "STALE_RESOURCE"]]);
    expect(await eventsOf(w.deliverableId)).toHaveLength(1);
  });

  // A task that was delivered from the board, before its video was.
  const fromBoard = async () => {
    const w = await approved();
    await setTask(w.taskId, "delivered");
    const [video, task] = [await deliverableRow(w.deliverableId), await taskRow(w.taskId)];
    return {
      w,
      held: { table: "deliverables", id: w.deliverableId } as const,
      delivering: () => deliver(w.deliverableId, "pm", video.rowVersion),
      reopening: () => move(w.taskId, "in_progress", task.rowVersion, "Wrong music"),
    };
  };
  it("deliver, then reopen: the video is reopened with its task", async () => {
    const { w, held, delivering, reopening } = await fromBoard();
    const [delivered, reopened] = await inOrder(held, delivering, reopening);
    expect([delivered.statusCode, reopened.statusCode], reopened.body).toEqual([200, 200]);
    expect([(await deliverableRow(w.deliverableId)).deliveredAt, await category(w.taskId)]).toEqual([null, "in_progress"]);
  });
  it("reopen, then deliver: the task is delivered with its video", async () => {
    const { w, held, delivering, reopening } = await fromBoard();
    const [reopened, delivered] = await inOrder(held, reopening, delivering);
    expect([reopened.statusCode, delivered.statusCode], delivered.body).toEqual([200, 200]);
    expect([(await deliverableRow(w.deliverableId)).deliveredAt, await category(w.taskId)]).toEqual([expect.any(Date), "delivered"]);
  });

  it("deliver, then a new upload: the upload is refused", async () => {
    const w = await approved();
    const [delivered, started] = await inOrder({ table: "deliverables", id: w.deliverableId }, () => deliver(w.deliverableId, "pm", 0), () => upload(w.deliverableId));
    expect([delivered.statusCode, codeOf(started)]).toEqual([200, [409, "DELIVERABLE_DELIVERED"]]);
  });

  const finishing = async () => {
    const w = await approved();
    const started = await upload(w.deliverableId);
    expect(started.statusCode, started.body).toBe(201);
    const session = json(started);
    storage.finalize(session.objectKey, { contentLength: 1000, contentType: session.contentType });
    return { w, id: session.id as string, complete: () => as("editor", "POST", `/uploads/${session.id}/complete`, {}), delivering: () => deliver(w.deliverableId, "pm", 0) };
  };
  it("deliver, then the end of an upload that had begun: no version is added", async () => {
    const { w, id, complete, delivering } = await finishing();
    const [delivered, completed] = await inOrder({ table: "deliverables", id: w.deliverableId }, delivering, complete);
    expect([delivered.statusCode, codeOf(completed)]).toEqual([200, [409, "DELIVERABLE_DELIVERED"]]);
    expect(await handle.db.select().from(versions).where(eq(versions.deliverableId, w.deliverableId))).toHaveLength(1);
    expect((await handle.db.select().from(uploadSessions).where(eq(uploadSessions.id, id)))[0]!.status).toBe("open");
  });
  it("the end of an upload, then deliver: not with a newer version on its way", async () => {
    const { w, complete, delivering } = await finishing();
    const [completed, delivered] = await inOrder({ table: "deliverables", id: w.deliverableId }, complete, delivering);
    expect([completed.statusCode, codeOf(delivered)], completed.body).toEqual([200, [409, "INVALID_TRANSITION"]]);
    expect((await deliverableRow(w.deliverableId)).deliveredAt).toBeNull();
  });
});

describe("final files ready", () => {
  const [GINA, GUS] = ["gina@client.test", "gus@client.test"];

  /** Sent to the client contact and two guests by link; Gina approved it, Gus was never heard of. */
  async function decided() {
    const w = await world();
    await handle.db.update(versions).set({ reviewStatus: "internal_approved" }).where(eq(versions.id, w.versionId));
    await handle.db.update(deliverables).set({ status: "internal_approved" }).where(eq(deliverables.id, w.deliverableId));
    const sent = await as("pm", "POST", `/videos/versions/${w.versionId}/send-to-client`, { expectedRowVersion: 0, clientUserIds: [ids.client], guestEmails: [GINA, GUS] });
    expect(sent.statusCode, sent.body).toBe(201);
    const { reviewRequest, shareLink } = json(sent);
    const token = (shareLink.url as string).split("/share/")[1]!;
    const share = `/api/v1/share/${token}`;
    const gina = new Browser();
    expect((await gina.enter(token, { name: "Gina", email: GINA })).statusCode).toBe(200);
    expect((await gina.send("POST", `${share}/verification`, {})).statusCode).toBe(202);
    expect((await gina.send("POST", `${share}/verification/confirm`, { code: guestCodes.at(-1)!.code })).statusCode).toBe(200);
    const approval = await gina.send("POST", `${share}/review-requests/${reviewRequest.id}/decisions`, { decision: "approve" }, { "idempotency-key": randomUUID() });
    expect(approval.statusCode, approval.body).toBe(201);
    return { ...w, requestId: reviewRequest.id as string, linkId: shareLink.id as string };
  }
  type Decided = Awaited<ReturnType<typeof decided>>;
  async function mailsOf(deliverableId: string) {
    const mails: OutgoingEmail[] = [];
    await runEmail(handle, [deliverableId], async (mail) => (mails.push(mail), { messageId: "m" }));
    return mails;
  }
  const told = async (deliverableId: string) => (await mailsOf(deliverableId)).map((mail) => mail.to).sort();

  it("goes to the client contact, in the Inbox and by mail, and to the guest who decided", async () => {
    const w = await decided();
    expect((await deliver(w.deliverableId)).statusCode).toBe(200);
    const mails = await mailsOf(w.deliverableId);
    const text = { subject: "Final files ready: Hero", body: "The final files of Hero are ready.", notificationType: "delivered" };
    expect(mails).toHaveLength(2);
    expect(mails.find((mail) => mail.to === "client@starship.test")).toMatchObject({ ...text, linkUrl: `/portal/videos/${w.versionId}` });
    expect(mails.find((mail) => mail.to === GINA)).toMatchObject({ ...text, userId: null, guest: { shareLinkId: w.linkId, tokenKeyId: expect.any(String), hasPasscode: false } });
    expect(await mailsOf(w.deliverableId)).toEqual([]);

    await runInbox(handle, [w.deliverableId]);
    const items = async (who: Who) => (await inboxOf(handle, ids[who], "delivered")).filter((row) => row.targetId === w.versionId);
    expect(await items("client")).toMatchObject([{ title: text.subject, body: text.body, linkUrl: `/portal/videos/${w.versionId}` }]);
    for (const who of ["client2", "pm", "owner", "editor"] as const) expect(await items(who), who).toEqual([]);
  });

  it.each<[string, (w: Decided) => Promise<unknown>, string[]]>([
    ["the task was reopened", (w) => reopen(w.taskId), []],
    ["the video was archived", (w) => handle.db.update(deliverables).set({ isArchived: true }).where(eq(deliverables.id, w.deliverableId)), []],
    ["the version was hidden", (w) => handle.db.update(versions).set({ isClientVisible: false }).where(eq(versions.id, w.versionId)), []],
    ["the link was revoked", (w) => as("pm", "DELETE", `/share-links/${w.linkId}`, { expectedRowVersion: 0 }), ["client@starship.test"]],
    ["the link expired", (w) => handle.db.update(shareLinks).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(shareLinks.id, w.linkId)), ["client@starship.test"]],
    ["the guest stopped the mails", (w) => handle.db.update(guestIdentities).set({ emailsStoppedAt: new Date() }).where(eq(guestIdentities.shareLinkId, w.linkId)), ["client@starship.test"]],
  ])("when %s before it went, only who may still open it hears", async (_what, change, expected) => {
    const w = await decided();
    expect((await deliver(w.deliverableId)).statusCode).toBe(200);
    await change(w);
    expect(await told(w.deliverableId)).toEqual(expected);
  });

  it("says nothing out of a suspended workspace, nor to a contact whose grant was taken", async () => {
    const w = await decided();
    expect((await deliver(w.deliverableId)).statusCode).toBe(200);
    await handle.db.update(workspaces).set({ status: "suspended" }).where(eq(workspaces.id, "a"));
    try {
      expect(await told(w.deliverableId)).toEqual([]);
    } finally {
      await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
    }
    const other = await decided();
    expect((await deliver(other.deliverableId)).statusCode).toBe(200);
    const grant = and(eq(clientProjectAccess.memberId, "m-client"), eq(clientProjectAccess.projectId, "project-a"));
    const [row] = await handle.db.select().from(clientProjectAccess).where(grant);
    await handle.db.delete(clientProjectAccess).where(grant);
    try {
      expect(await told(other.deliverableId)).toEqual([GINA]);
    } finally {
      await handle.db.insert(clientProjectAccess).values(row!);
    }
  });

  it("writes once to a guest who decided twice, by the newest link that still opens", async () => {
    const w = await decided();
    // An earlier cut she answered by another link, which still opens.
    const [identity] = await handle.db.select().from(guestIdentities).where(eq(guestIdentities.shareLinkId, w.linkId));
    const [link] = await handle.db.select().from(shareLinks).where(eq(shareLinks.id, w.linkId));
    const [older, olderIdentity] = [randomUUID(), randomUUID()];
    await handle.db.insert(shareLinks).values({ ...link!, id: older, tokenHash: `h-${older}` });
    await handle.db.insert(guestIdentities).values({ ...identity!, id: olderIdentity, shareLinkId: older });
    const [request] = await handle.db.select().from(reviewRequests).where(eq(reviewRequests.id, w.requestId));
    const [decision] = await handle.db.select().from(reviewDecisions).where(eq(reviewDecisions.requestId, w.requestId));
    await handle.db.transaction(async (tx) => {
      const requestId = randomUUID();
      await tx.insert(reviewRequests).values({ ...request!, id: requestId, status: "changes_requested" });
      const [seat] = await tx.insert(reviewRequestReviewers).values({ id: randomUUID(), workspaceId: "a", requestId, guestEmail: GINA, state: "changes_requested" }).returning();
      await tx.insert(reviewDecisions).values({
        ...decision!, id: randomUUID(), requestId, reviewerId: seat!.id, decision: "request_changes", reason: "Louder", decidedById: olderIdentity, createdAt: new Date(Date.now() - 60_000),
      });
    });
    expect((await deliver(w.deliverableId)).statusCode).toBe(200);
    const linksOf = (mails: OutgoingEmail[]) => mails.filter((mail) => mail.to === GINA).map((mail) => mail.guest?.shareLinkId);
    expect(linksOf(await mailsOf(w.deliverableId))).toEqual([w.linkId]);

    await reopen(w.taskId);
    await as("pm", "DELETE", `/share-links/${w.linkId}`, { expectedRowVersion: 0 });
    expect((await deliver(w.deliverableId)).statusCode).toBe(200);
    expect(linksOf(await mailsOf(w.deliverableId))).toEqual([older]);
  });
});
