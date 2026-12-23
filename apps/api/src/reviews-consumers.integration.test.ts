/**
 * A8b: Inbox consumers, duplicate delivery (Inbox and email), and events:replay.
 */
import { markVersionReady } from "@repo/commands";
import { createRepository } from "@repo/db";
import { listReplayCandidates, markStaleEmailDeliveriesUnknown, reviveDeadEvents } from "@repo/db/outbox";
import {
  deliverables,
  editorLedgerEntries,
  emailDeliveries,
  eq,
  generateId,
  notificationPreferences,
  notifications,
  outboxEvents,
  processedEvents,
  reviewRequestReviewers,
  versions,
  workspaceMembers,
  workspaces,
} from "@repo/db/testing";
import { EMAIL_QUEUE, INBOX_QUEUE, replayEvents, TRANSCODE_QUEUE, type ReplayQueue } from "@repo/events";
import { parseConsumerEvent } from "@repo/events/consumers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { consumerEventOf, eventRows, inboxOf, runEmail, runInbox } from "../test/consume.js";
import { analyzeTestDatabase, handle } from "../test/fixtures.js";
import {
  as,
  decide,
  ids,
  json,
  open,
  requestRow,
  startReviewsHarness,
  stopHarness,
  versionRow,
  world,
} from "../test/reviews-harness.js";

beforeAll(startReviewsHarness, 60_000);
afterAll(stopHarness);

describe("A8b: Inbox consumers", () => {
  beforeAll(async () => {
    await handle.db.update(workspaces).set({ payoutsEnabled: true }).where(eq(workspaces.id, "a"));
    await analyzeTestDatabase();
  });

  const aggregatesOf = async (w: { versionId: string }, requestId: string) => [requestId, w.versionId];

  it("payable_editor_id null at final approval creates a PM Inbox item", async () => {
    const w = await world();
    await handle.db.update(deliverables).set({ payableEditorId: null }).where(eq(deliverables.id, w.deliverableId));
    const requestId = await open(w, "pm", { isFinal: true, reviewers: [{ userId: ids.pm2 }] });
    expect((await decide("pm2", requestId)).statusCode).toBe(201);
    expect(await handle.db.select().from(editorLedgerEntries).where(eq(editorLedgerEntries.deliverableId, w.deliverableId))).toHaveLength(0);

    await runInbox(handle, await aggregatesOf(w, requestId));
    const missing = await inboxOf(handle, ids.pm, "payable_editor_missing");
    expect(missing).toHaveLength(1);
    expect(missing[0]).toMatchObject({ workspaceId: "a", targetType: "review_request", targetId: requestId, projectId: "project-a" });
    expect(missing[0]!.sourceEventId).not.toBeNull();
    // The decider is the actor: nothing for themselves. The uploader hears the outcome.
    expect((await inboxOf(handle, ids.pm2)).map((n) => n.type)).toEqual(["review_requested"]);
    expect(await inboxOf(handle, ids.editor, "review_decided")).toHaveLength(1);
  });

  it("internal approval creates the PM 'Send to client' Inbox item", async () => {
    const w = await world();
    const requestId = await open(w, "editor", { reviewers: [{ userId: ids.pm2 }] });
    expect((await decide("pm2", requestId)).statusCode).toBe(201);
    await runInbox(handle, await aggregatesOf(w, requestId));
    // Nobody is assigned as PM to project-a and the requester is an editor, so the owners are told.
    const ready = await inboxOf(handle, ids.owner, "send_to_client_ready");
    expect(ready.filter((n) => n.targetId === requestId)).toHaveLength(1);
    expect(ready.find((n) => n.targetId === requestId)!.linkUrl).toBe(`/projects/project-a/videos/${w.versionId}`);
    // The seat holder saw the request; the editor who asked hears the approval.
    expect((await inboxOf(handle, ids.pm2, "review_requested")).filter((n) => n.targetId === requestId)).toHaveLength(1);
    expect((await inboxOf(handle, ids.editor, "review_decided")).filter((n) => n.targetId === requestId)).toHaveLength(1);
  });

  it("no eligible reviewers left notifies the PM", async () => {
    const w = await world();
    const requestId = await open(w, "pm", { rule: "all", reviewers: [{ userId: ids.pm2 }, { userId: ids.owner2 }] });
    const seats = await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, requestId));
    const otherSeat = seats.find((seat) => seat.userId === ids.owner2)!;
    const pm2Seat = seats.find((seat) => seat.userId === ids.pm2)!;
    await handle.db.update(reviewRequestReviewers).set({ state: "ineligible" }).where(eq(reviewRequestReviewers.id, otherSeat.id));
    const version = await requestRow(requestId);
    const removed = await as("owner", "PATCH", `/review-requests/${requestId}/reviewers`, { remove: [pm2Seat.id], expectedRowVersion: version.rowVersion }, null);
    expect(removed.statusCode, removed.body).toBe(200);
    expect((await eventRows(handle, [requestId])).map((e) => e.type)).toContain("review.no_eligible_reviewers");

    await runInbox(handle, [requestId]);
    const told = (await inboxOf(handle, ids.pm, "no_eligible_reviewers")).filter((n) => n.targetId === requestId);
    expect(told).toHaveLength(1);
  });

  it("version ready notifies the uploader; supersede notifies the old request's reviewers", async () => {
    const w = await world();
    const requestId = await open(w, "editor", { reviewers: [{ userId: ids.pm }] });
    const v2 = generateId();
    await handle.db.insert(versions).values({
      id: v2, workspaceId: "a", deliverableId: w.deliverableId, versionNumber: 2, originalKey: "a/2.mp4",
      uploadedBy: ids.editor, processingStatus: "processing",
    });
    const repo = createRepository(handle.db).systemScope("a", "test: v2 ready");
    expect(await markVersionReady(repo, { versionId: v2 })).toBe("ready");
    await runInbox(handle, [requestId, v2, w.versionId]);

    const ready = (await inboxOf(handle, ids.editor, "version_ready")).filter((n) => n.targetId === v2);
    expect(ready).toHaveLength(1);
    expect(ready[0]!.title).toBe("Version 2 is ready");
    const closed = (await inboxOf(handle, ids.pm, "review_closed")).filter((n) => n.targetId === requestId);
    expect(closed).toHaveLength(1);
    expect(closed[0]!.body).toContain("replaced by a newer version");
  });

  it("a client seat gets a client link and text with no internal state", async () => {
    const w = await world();
    const internal = await open(w, "editor", { reviewers: [{ userId: ids.pm2 }] });
    expect((await decide("pm2", internal)).statusCode).toBe(201);
    const version = await versionRow(w.versionId);
    const asked = await as("pm", "POST", `/videos/versions/${w.versionId}/review-requests`, {
      stage: "client",
      reviewers: [{ userId: ids.client }],
      expectedRowVersion: version.rowVersion,
    });
    expect(asked.statusCode, asked.body).toBe(201);
    const requestId = json(asked).reviewRequest.id as string;
    await runInbox(handle, [requestId]);
    const [item] = (await inboxOf(handle, ids.client, "review_requested")).filter((n) => n.targetId === requestId);
    expect(item).toBeDefined();
    expect(item!.linkUrl).toBe(`/portal/videos/${w.versionId}`);
    expect(`${item!.title} ${item!.body}`).not.toMatch(/internal|in_review|changes_requested/i);
  });

  it("skips a seat holder who lost access before delivery (F10)", async () => {
    const w = await world();
    const requestId = await open(w, "editor", { reviewers: [{ userId: ids.pm }] });
    await handle.db.update(workspaceMembers).set({ role: "editor" }).where(eq(workspaceMembers.id, "m-pm"));
    try {
      await runInbox(handle, [requestId]);
      // An editor not assigned to the task can no longer see the request.
      expect((await inboxOf(handle, ids.pm, "review_requested")).filter((n) => n.targetId === requestId)).toHaveLength(0);
    } finally {
      await handle.db.update(workspaceMembers).set({ role: "project_manager" }).where(eq(workspaceMembers.id, "m-pm"));
    }
  });
});

describe("A8b: duplicate delivery", () => {
  const processedOf = (consumer: string, aggregateIds: string[]) =>
    eventRows(handle, aggregateIds).then(async (rows) => {
      const all = await handle.db.select().from(processedEvents).where(eq(processedEvents.consumer, consumer));
      return all.filter((p) => rows.some((r) => r.id === p.eventId));
    });
  const notificationsOf = (requestId: string) =>
    handle.db.select().from(notifications).where(eq(notifications.targetId, requestId));

  /** A request whose approval produces Inbox rows and emails. */
  async function approved() {
    const w = await world();
    const requestId = await open(w, "editor", { reviewers: [{ userId: ids.pm2 }] });
    expect((await decide("pm2", requestId)).statusCode).toBe(201);
    return { w, requestId };
  }

  it("Inbox: a second delivery in sequence changes nothing", async () => {
    const { requestId } = await approved();
    const first = await runInbox(handle, [requestId]);
    const rows = await notificationsOf(requestId);
    expect(rows.length).toBeGreaterThan(0);
    expect(first.every((r) => r.processed)).toBe(true);
    const again = await runInbox(handle, [requestId]);
    expect(again.every((r) => !r.processed && r.inserted === 0)).toBe(true);
    expect(await notificationsOf(requestId)).toHaveLength(rows.length);
    expect(await processedOf("inbox", [requestId])).toHaveLength(first.length);
  });

  it("Inbox: two deliveries at once leave one processed row and one set of notifications", async () => {
    const { requestId } = await approved();
    const [a, b] = await Promise.all([runInbox(handle, [requestId]), runInbox(handle, [requestId])]);
    const events = await eventRows(handle, [requestId]);
    // Each event is processed by exactly one of the two runs.
    expect(a.filter((r) => r.processed).length + b.filter((r) => r.processed).length).toBe(events.length);
    expect(await processedOf("inbox", [requestId])).toHaveLength(events.length);
    const rows = await notificationsOf(requestId);
    const keys = rows.map((n) => `${n.userId}:${n.type}:${n.sourceEventId}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("Inbox: the unique index stops a duplicate row even without a processed row", async () => {
    const { requestId } = await approved();
    await runInbox(handle, [requestId]);
    const before = await notificationsOf(requestId);
    await handle.db.delete(processedEvents).where(eq(processedEvents.consumer, "inbox"));
    const again = await runInbox(handle, [requestId]);
    expect(again.every((r) => r.processed && r.inserted === 0)).toBe(true);
    expect(await notificationsOf(requestId)).toHaveLength(before.length);
  });

  it("Inbox: publishes one badge update per new row, after commit", async () => {
    const { requestId } = await approved();
    const published: { channel: string; userId: string }[] = [];
    await runInbox(handle, [requestId], async (channel, message) => {
      published.push({ channel, userId: JSON.parse(message).userId });
    });
    const rows = await notificationsOf(requestId);
    expect(published).toHaveLength(rows.length);
    expect(published.every((p) => p.channel === "codec:notifications")).toBe(true);
    await runInbox(handle, [requestId], async () => {
      throw new Error("must not publish a duplicate");
    });
  });

  const sink = () => {
    const sent: { deliveryId: string; userId: string | null }[] = [];
    return { sent, deliver: async (mail: { deliveryId: string; userId: string | null }) => (sent.push(mail), { messageId: mail.deliveryId }) };
  };
  const deliveriesOf = (requestId: string) =>
    eventRows(handle, [requestId]).then(async (rows) =>
      (await handle.db.select().from(emailDeliveries)).filter((d) => rows.some((r) => r.id === d.eventId)),
    );

  it("email: a duplicate delivery sends once, in sequence and in parallel", async () => {
    const { requestId } = await approved();
    const { sent, deliver } = sink();
    await runEmail(handle, [requestId], deliver);
    const once = sent.length;
    expect(once).toBeGreaterThan(0);
    await runEmail(handle, [requestId], deliver);
    expect(sent).toHaveLength(once);

    const parallel = await approved();
    const other = sink();
    await Promise.all([runEmail(handle, [parallel.requestId], other.deliver), runEmail(handle, [parallel.requestId], other.deliver)]);
    expect(other.sent).toHaveLength(once);
    const rows = await deliveriesOf(parallel.requestId);
    expect(rows.every((r) => r.status === "sent")).toBe(true);
    expect(new Set(rows.map((r) => `${r.eventId}:${r.recipient}:${r.template}`)).size).toBe(rows.length);
    expect(await processedOf("email", [parallel.requestId])).toHaveLength(2);
  });

  it("email: a failed send is retried alone and is not recorded as processed until every mail is final", async () => {
    const { requestId } = await approved();
    let calls = 0;
    const failing = async (mail: { deliveryId: string }) => {
      calls++;
      if (calls === 1) throw new Error("smtp down");
      return { messageId: mail.deliveryId };
    };
    const rows = await eventRows(handle, [requestId], ["review.requested"]);
    await expect(runEmail(handle, [requestId], failing)).rejects.toThrow(/failed: smtp down/);
    const [failed] = await deliveriesOf(requestId);
    expect(failed).toMatchObject({ status: "failed", attempts: 1 });
    expect(await processedOf("email", [requestId])).toHaveLength(0);

    const ok = sink();
    await runEmail(handle, [requestId], ok.deliver);
    const final = await deliveriesOf(requestId);
    expect(final.every((d) => d.status === "sent")).toBe(true);
    expect(final.find((d) => d.id === failed!.id)!.attempts).toBe(2);
    expect(rows.length).toBe(1);
    expect(await processedOf("email", [requestId])).toHaveLength(2);
  });

  it("email: a crash in sending is never resent; reconciliation marks it unknown", async () => {
    const { requestId } = await approved();
    const { sent, deliver } = sink();
    // The worker claimed the row and died before the mark.
    const [requested] = await eventRows(handle, [requestId], ["review.requested"]);
    await handle.db.insert(emailDeliveries).values({
      id: generateId(), workspaceId: "a", eventId: requested!.id, recipientKind: "user",
      recipient: ids.pm2, template: "review_requested", status: "sending", attempts: 1,
      updatedAt: new Date(Date.now() - 2 * 3600_000),
    });
    const results = await runEmail(handle, [requestId], deliver);
    expect(sent.filter((m) => m.userId === ids.pm2)).toHaveLength(0);
    expect(results[0]).toMatchObject({ processed: false, sent: 0, busy: 1 });
    // The event with the stuck row is not recorded; the other email event is.
    expect((await processedOf("email", [requestId])).map((p) => p.eventId)).not.toContain(requested!.id);

    const stale = await markStaleEmailDeliveriesUnknown(handle.db);
    expect(stale.map((row) => row.eventId)).toContain(String(requested!.id));
    expect((await deliveriesOf(requestId)).find((d) => d.recipient === ids.pm2)!.status).toBe("unknown");

    await runEmail(handle, [requestId], deliver);
    expect(sent.filter((m) => m.userId === ids.pm2)).toHaveLength(0);
    expect((await processedOf("email", [requestId])).map((p) => p.eventId)).toContain(requested!.id);
  });

  it("email: preferences suppress the mail but the Inbox row still exists", async () => {
    const { requestId } = await approved();
    await handle.db
      .insert(notificationPreferences)
      .values({ id: generateId(), workspaceId: "a", userId: ids.pm2, emailApprovals: false, unsubscribeToken: generateId() })
      .onConflictDoUpdate({ target: [notificationPreferences.workspaceId, notificationPreferences.userId], set: { emailApprovals: false } });
    const { sent, deliver } = sink();
    await runEmail(handle, [requestId], deliver);
    await runInbox(handle, [requestId]);
    expect(sent.filter((m) => m.userId === ids.pm2)).toHaveLength(0);
    const row = (await deliveriesOf(requestId)).find((d) => d.recipient === ids.pm2)!;
    expect(row.status).toBe("suppressed");
    expect((await inboxOf(handle, ids.pm2, "review_requested")).filter((n) => n.targetId === requestId)).toHaveLength(1);
    await handle.db.update(notificationPreferences).set({ emailApprovals: true }).where(eq(notificationPreferences.userId, ids.pm2));
  });
});

describe("A8b: events:replay", () => {
  const store = {
    candidates: (query: Parameters<typeof listReplayCandidates>[1]) => listReplayCandidates(handle.db, query),
    revive: (ids: readonly string[]) => reviveDeadEvents(handle.db, ids),
  };
  const EPOCH = new Date("2000-01-01T00:00:00Z");

  /** A queue that remembers what was added; `states` pretends jobs already exist. */
  function recordingQueue(states: Record<string, string> = {}) {
    const added: { jobId: string; data: Record<string, unknown> }[] = [];
    const retried: string[] = [];
    const queue: ReplayQueue = {
      getJob: async (id) =>
        states[id]
          ? { getState: async () => states[id]!, retry: async () => void retried.push(id), remove: async () => undefined }
          : undefined,
      add: async (_name, data, options) => void added.push({ jobId: options.jobId, data }),
    };
    return { queue, added, retried };
  }
  const replay = (queueName: string, processedBy: string | undefined, queue: ReplayQueue, extra: object = {}) =>
    replayEvents({ store, queue, queueName, processedBy, from: EPOCH, workspaceId: "a", log: () => undefined, ...extra });

  /** An approved request whose events the relay already marked published, before any consumer existed. */
  async function approvedRequest() {
    const w = await world();
    const requestId = await open(w, "editor", { reviewers: [{ userId: ids.pm2 }] });
    expect((await decide("pm2", requestId)).statusCode).toBe(201);
    await handle.db.update(outboxEvents).set({ status: "published", publishedAt: new Date() }).where(eq(outboxEvents.aggregateId, requestId));
    return requestId;
  }

  it("redelivers events whose job was lost; the consumer then does the work once, and a second replay finds nothing", async () => {
    const requestId = await approvedRequest();
    expect(await inboxOf(handle, ids.pm2, "review_requested").then((rows) => rows.filter((n) => n.targetId === requestId))).toHaveLength(0);
    const mine = new Set((await eventRows(handle, [requestId])).map((row) => String(row.id)));

    const first = recordingQueue();
    const summary = await replay(INBOX_QUEUE, "inbox", first.queue);
    const forThisRequest = first.added.filter((job) => mine.has(String(job.data.eventId)));
    expect(forThisRequest.length).toBeGreaterThan(0);
    expect(summary.readded).toBeGreaterThanOrEqual(forThisRequest.length);

    // The jobs carry the envelope the consumer reads; run them as the worker would.
    const { consumeInbox } = await import("@repo/events/consumers");
    for (const job of forThisRequest) await consumeInbox({ db: handle.db }, parseConsumerEvent(job.data));
    expect((await inboxOf(handle, ids.pm2, "review_requested")).filter((n) => n.targetId === requestId)).toHaveLength(1);

    const second = recordingQueue();
    await replay(INBOX_QUEUE, "inbox", second.queue);
    expect(second.added.filter((job) => mine.has(String(job.data.eventId)))).toEqual([]);
  });

  it("retries a failed job and leaves a waiting one", async () => {
    const requestId = await approvedRequest();
    const [requested] = await eventRows(handle, [requestId], ["review.requested"]);
    const [completed] = await eventRows(handle, [requestId], ["review.completed"]);
    const f = recordingQueue({ [`evt-${requested!.id}`]: "failed", [`evt-${completed!.id}`]: "waiting" });
    const summary = await replay(EMAIL_QUEUE, "email", f.queue);
    expect(f.retried).toEqual([`evt-${requested!.id}`]);
    expect(f.added.map((job) => job.jobId)).not.toContain(`evt-${completed!.id}`);
    expect(summary.retried).toBe(1);
    expect(summary.inFlight).toBe(1);
  });

  it("--dry-run only counts; --include-dead revives dead events for the relay", async () => {
    const requestId = await approvedRequest();
    const [requested] = await eventRows(handle, [requestId], ["review.requested"]);
    await handle.db.update(outboxEvents).set({ status: "dead", lastError: "poison" }).where(eq(outboxEvents.id, requested!.id));
    const readStatus = async () => (await handle.db.select().from(outboxEvents).where(eq(outboxEvents.id, requested!.id)))[0]!;

    const withoutDead = await replay(INBOX_QUEUE, "inbox", recordingQueue().queue);
    expect(withoutDead.revived).toBe(0);
    expect((await readStatus()).status).toBe("dead");

    const dry = recordingQueue();
    const counted = await replay(INBOX_QUEUE, "inbox", dry.queue, { includeDead: true, dryRun: true });
    expect(counted).toMatchObject({ dryRun: true, revived: 1 });
    expect(dry.added).toEqual([]);
    expect((await readStatus()).status).toBe("dead");

    const applied = await replay(INBOX_QUEUE, "inbox", recordingQueue().queue, { includeDead: true });
    expect(applied.revived).toBe(1);
    expect(await readStatus()).toMatchObject({ status: "pending", attempts: 0, lastError: null });
  });

  it("skips migrated legacy rows with extra legacyId fields and unknown legacy types, without failing", async () => {
    const versionId = generateId();
    const payload = { workspaceId: "a", assetId: generateId(), versionId, originalObjectKey: "a/old.mp4", previewPrefix: `a/derived/${versionId}/` };
    await handle.db.insert(outboxEvents).values([
      {
        workspaceId: "a", type: "version.transcode_requested", aggregateType: "version", aggregateId: versionId,
        aggregateSeq: 0, payload: { ...payload, legacyId: "old-outbox-id", legacyIdempotencyKey: null },
        status: "published", publishedAt: new Date(), occurredAt: new Date("2025-06-01T00:00:00Z"),
      },
      {
        workspaceId: "a", type: "script.converted_to_project", aggregateType: "script", aggregateId: generateId(),
        aggregateSeq: 0, payload: { scriptId: "s", legacyId: "old-2", legacyIdempotencyKey: "key" },
        status: "published", publishedAt: new Date(), occurredAt: new Date("2025-06-01T00:00:00Z"),
      },
    ]);
    const f = recordingQueue();
    const summary = await replay(TRANSCODE_QUEUE, undefined, f.queue);
    expect(summary.skippedLegacy).toBeGreaterThanOrEqual(1);
    expect(summary.skippedPoison).toBe(0);
    expect(f.added.map((job) => job.jobId)).not.toContain(versionId);
  });

  it("limits to a workspace and a window", async () => {
    const requestId = await approvedRequest();
    const none = recordingQueue();
    const other = await replay(INBOX_QUEUE, "inbox", none.queue, { workspaceId: "b" });
    expect(other.considered).toBe(0);
    const future = await replay(INBOX_QUEUE, "inbox", none.queue, { from: new Date(Date.now() + 3600_000) });
    expect(future.considered).toBe(0);
    const past = await replay(INBOX_QUEUE, "inbox", none.queue, { from: EPOCH, to: new Date("2001-01-01") });
    expect(past.considered).toBe(0);
    expect(requestId).toBeDefined();
    expect(consumerEventOf).toBeDefined();
  });
});
