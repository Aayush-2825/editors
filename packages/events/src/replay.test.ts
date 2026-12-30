import { describe, expect, it } from "vitest";
import { EMAIL_QUEUE, INBOX_QUEUE, TRANSCODE_QUEUE } from "./routes.js";
import { replayEvents, type ReplayCandidateEvent, type ReplayJob, type ReplayQueue, type ReplayQuery, type ReplayStore } from "./replay.js";

const requested = (id: string, over: Partial<ReplayCandidateEvent> = {}): ReplayCandidateEvent => ({
  id,
  workspaceId: "w",
  type: "review.requested",
  schemaVersion: 1,
  aggregateType: "review_request",
  aggregateId: `r${id}`,
  aggregateSeq: 0,
  actor: { kind: "member", id: "u" },
  payload: { requestId: `r${id}`, projectId: "p", deliverableId: "d", versionId: "v", taskId: null, stage: "internal", rule: "any", isFinal: false, seatIds: ["s"] },
  attempts: 1,
  occurredAt: new Date("2026-01-01T00:00:00Z"),
  status: "published",
  ...over,
});

function fakes(events: ReplayCandidateEvent[], jobs: Record<string, string> = {}) {
  const calls: string[] = [];
  const queries: ReplayQuery[] = [];
  const added: { name: string; data: Record<string, unknown>; jobId: string }[] = [];
  const revived: string[][] = [];
  const store: ReplayStore = {
    candidates: async (query) => (queries.push(query), events),
    revive: async (ids) => (revived.push([...ids]), ids.length),
  };
  const queue: ReplayQueue = {
    getJob: async (id) => {
      const state = jobs[id];
      if (!state) return undefined;
      const job: ReplayJob = {
        getState: async () => state,
        retry: async () => void calls.push(`retry ${id}`),
        remove: async () => void calls.push(`remove ${id}`),
      };
      return job;
    },
    add: async (name, data, options) => void added.push({ name, data, jobId: options.jobId }),
  };
  return { store, queue, calls, queries, added, revived };
}
const base = { from: new Date("2026-01-01"), log: () => undefined };

describe("replayEvents", () => {
  it("asks only for the queue's event types, in the window, minus what the consumer processed", async () => {
    const f = fakes([]);
    await replayEvents({ ...base, ...f, queueName: EMAIL_QUEUE, processedBy: "email", workspaceId: "w", to: new Date("2026-02-01") });
    expect(f.queries[0]).toMatchObject({
      types: ["review.requested", "delivery.sent_to_client", "deliverable.delivered", "review.completed", "review.reviewers_amended", "workspace.storage_level_raised", "task.assigned", "comment.created", "comment.mentioned", "chat.message_created", "billing.invoice_issued", "billing.payment_confirmed", "billing.grace_reminder", "canvas.published"],
      processedBy: "email",
      workspaceId: "w",
      includeDead: false,
    });
  });

  it("adds a lost job, retries a failed one, and leaves a waiting or active one", async () => {
    const f = fakes([requested("1"), requested("2"), requested("3"), requested("4")], {
      "evt-2": "failed",
      "evt-3": "waiting",
      "evt-4": "completed",
    });
    const summary = await replayEvents({ ...base, ...f, queueName: INBOX_QUEUE, processedBy: "inbox" });
    expect(summary).toMatchObject({ considered: 4, retried: 1, readded: 2, inFlight: 1, revived: 0 });
    expect(f.calls).toEqual(["retry evt-2", "remove evt-4"]);
    expect(f.added.map((a) => a.jobId)).toEqual(["evt-1", "evt-4"]);
    expect(f.added[0]!.data).toMatchObject({ eventId: "1", type: "review.requested", workspaceId: "w", payload: { requestId: "r1" } });
  });

  it("--dry-run counts and changes nothing", async () => {
    const f = fakes([requested("1"), requested("2", { status: "dead" }), requested("3")], { "evt-3": "failed" });
    const summary = await replayEvents({ ...base, ...f, queueName: INBOX_QUEUE, includeDead: true, dryRun: true });
    expect(summary).toMatchObject({ dryRun: true, retried: 1, readded: 1, revived: 1 });
    expect(f.calls).toEqual([]);
    expect(f.added).toEqual([]);
    expect(f.revived).toEqual([]);
  });

  it("--include-dead sends dead events back to the relay instead of adding jobs", async () => {
    const f = fakes([requested("1", { status: "dead" }), requested("2")]);
    const summary = await replayEvents({ ...base, ...f, queueName: INBOX_QUEUE, includeDead: true });
    expect(f.queries[0]!.includeDead).toBe(true);
    expect(f.revived).toEqual([["1"]]);
    expect(f.added.map((a) => a.jobId)).toEqual(["evt-2"]);
    expect(summary.revived).toBe(1);
  });

  it("skips rows the A7a migration carried over, without parsing them", async () => {
    const transcode = {
      workspaceId: "w", assetId: "d", versionId: "v1", originalObjectKey: "k", previewPrefix: "p/",
    };
    const legacy = requested("1", {
      type: "version.transcode_requested",
      aggregateType: "version",
      payload: { ...transcode, legacyId: "old-1", legacyIdempotencyKey: "k" },
    });
    const live = requested("2", { type: "version.transcode_requested", aggregateType: "version", payload: transcode });
    const f = fakes([legacy, live]);
    const summary = await replayEvents({ ...base, ...f, queueName: TRANSCODE_QUEUE });
    expect(summary).toMatchObject({ considered: 2, skippedLegacy: 1, skippedPoison: 0, readded: 1 });
    expect(f.added).toEqual([{ name: "transcode", data: transcode, jobId: "v1" }]);
  });

  it("skips a payload the catalogue rejects and says so", async () => {
    const messages: string[] = [];
    const f = fakes([requested("1", { payload: { nonsense: true } })]);
    const summary = await replayEvents({ ...base, ...f, queueName: INBOX_QUEUE, log: (m) => messages.push(m) });
    expect(summary).toMatchObject({ skippedPoison: 1, readded: 0 });
    expect(messages[0]).toMatch(/skipping outbox event 1/);
  });
});
