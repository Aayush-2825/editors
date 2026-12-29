import { describe, expect, it } from "vitest";
import { EVENT_CATALOGUE, EVENT_TYPES, parseEventPayload } from "./catalogue.js";
import { destinationsFor, EMAIL_QUEUE, eventJobId, INBOX_QUEUE, PREVIEW_QUEUE, REALTIME_ACCESS_QUEUE, TRANSCODE_QUEUE, typesForQueue } from "./routes.js";

const transcode = {
  workspaceId: "w",
  assetId: "d",
  versionId: "v",
  originalObjectKey: "workspaces/w/uploads/u/original",
  previewPrefix: "workspaces/w/derived/v/",
};

describe("parseEventPayload", () => {
  it("accepts a valid event", () => {
    const parsed = parseEventPayload({
      type: "version.transcode_requested",
      schemaVersion: 1,
      aggregateType: "version",
      payload: transcode,
    });
    expect(parsed).toEqual({ ok: true, type: "version.transcode_requested", payload: transcode });
  });

  it.each([
    ["an unknown type", { type: "nope", schemaVersion: 1, aggregateType: "version", payload: transcode }],
    ["an unknown schema version", { type: "version.transcode_requested", schemaVersion: 2, aggregateType: "version", payload: transcode }],
    ["the wrong aggregate", { type: "version.transcode_requested", schemaVersion: 1, aggregateType: "task", payload: transcode }],
    ["a missing field", { type: "version.transcode_requested", schemaVersion: 1, aggregateType: "version", payload: { ...transcode, versionId: undefined } }],
    ["an extra field", { type: "version.transcode_requested", schemaVersion: 1, aggregateType: "version", payload: { ...transcode, email: "a@b.c" } }],
    ["a non-object payload", { type: "version.transcode_requested", schemaVersion: 1, aggregateType: "version", payload: "x" }],
  ])("refuses %s as poison", (_label, event) => {
    expect(parseEventPayload(event).ok).toBe(false);
  });

  it("keeps personal data out of every payload", () => {
    const keys = EVENT_TYPES.flatMap((type) => Object.keys(EVENT_CATALOGUE[type].payload.shape));
    for (const forbidden of ["email", "name", "token", "passcode", "reason_text"]) {
      expect(keys.filter((key) => key.toLowerCase().includes(forbidden))).toEqual([]);
    }
  });
});

describe("routes", () => {
  it("sends the transcode request to the transcode queue keyed by version", () => {
    const [destination] = destinationsFor("version.transcode_requested");
    expect(destination?.queue).toBe(TRANSCODE_QUEUE);
    expect(destination?.jobId({ id: "42", payload: transcode })).toBe("v");
    expect(destination?.data?.({ id: "42", payload: transcode })).toEqual(transcode);
  });

  it("sends a preview request to its own queue, keyed by the file", () => {
    const payload = { workspaceId: "w", projectFileId: "f" };
    const [destination, ...others] = destinationsFor("project_file.preview_requested");
    expect(others).toEqual([]);
    expect(destination?.queue).toBe(PREVIEW_QUEUE);
    expect(PREVIEW_QUEUE).not.toBe(TRANSCODE_QUEUE);
    expect(destination?.jobId({ id: "42", payload })).toBe("f");
    expect(destination?.data?.({ id: "42", payload })).toEqual(payload);
  });

  it("names event jobs so BullMQ accepts them (never all digits, never a colon)", () => {
    const jobId = eventJobId({ id: "123" });
    expect(jobId).toBe("evt-123");
    expect(/^\d+$/.test(jobId) || jobId.includes(":")).toBe(false);
  });

  it("routes each event to the consumer queues that handle it, and nothing else", () => {
    const queues = (type: Parameters<typeof destinationsFor>[0]) => destinationsFor(type).map((d) => d.queue);
    expect(queues("review.requested")).toEqual([INBOX_QUEUE, EMAIL_QUEUE]);
    expect(queues("review.completed")).toEqual([INBOX_QUEUE, EMAIL_QUEUE]);
    expect(queues("review.reviewers_amended")).toEqual([INBOX_QUEUE, EMAIL_QUEUE]);
    expect(queues("delivery.sent_to_client")).toEqual([EMAIL_QUEUE]);
    expect(queues("deliverable.delivered")).toEqual([INBOX_QUEUE, EMAIL_QUEUE]);
    expect(queues("workspace.storage_level_raised")).toEqual([INBOX_QUEUE, EMAIL_QUEUE]);
    expect(queues("billing.invoice_issued")).toEqual([INBOX_QUEUE, EMAIL_QUEUE]);
    expect(queues("billing.grace_reminder")).toEqual([INBOX_QUEUE, EMAIL_QUEUE]);
    for (const type of ["review.decided", "review.cancelled", "review.superseded", "review.no_eligible_reviewers", "version.ready", "version.failed"] as const) {
      expect(queues(type)).toEqual([INBOX_QUEUE]);
    }
    for (const type of ["task.assigned", "comment.created", "chat.message_created", "billing.payment_confirmed"] as const) expect(queues(type)).toEqual([INBOX_QUEUE, EMAIL_QUEUE]);
    for (const type of ["raw.assigned", "billing.payment_failed", "billing.payment_due", "billing.invoice_voided", "billing.grace_extended", "workspace.grace_ended"] as const) {
      expect(queues(type)).toEqual([INBOX_QUEUE]);
    }
    expect(queues("member.access_changed")).toEqual([REALTIME_ACCESS_QUEUE]);
    expect(queues("workspace.status_changed")).toEqual([REALTIME_ACCESS_QUEUE]);
    // No consumer yet (activity feed later).
    for (const type of ["version.upload_completed", "share_link.created", "share_link.revoked", "deliverable.payable_editor_changed"] as const) {
      expect(queues(type)).toEqual([]);
    }
  });

  it("names the subject of a review once: a video by its own ids, anything else by `subject`", () => {
    const payload = EVENT_CATALOGUE["review.cancelled"].payload;
    const video = { requestId: "r", projectId: "p", deliverableId: "d", versionId: "v", taskId: null, command: "cancel", reason: null };
    const subject = { kind: "script_version", containerId: "s", versionId: "sv" };
    const script = { ...video, deliverableId: null, versionId: null, subject };
    expect([video, script].map((of) => payload.safeParse(of).success)).toEqual([true, true]);
    for (const wrong of [
      { ...video, subject },
      { ...video, versionId: null },
      { ...script, subject: undefined },
      { ...script, versionId: "v" },
      { ...script, taskId: "t" },
      { ...script, subject: { ...subject, kind: "version" } },
      { ...script, subject: { ...subject, title: "Opening" } },
    ]) {
      expect(payload.safeParse(wrong).success, JSON.stringify(wrong)).toBe(false);
    }
  });

  it("tells of a script by its ids alone", () => {
    const { payload } = EVENT_CATALOGUE["script.version_published"];
    const published = { scriptId: "s", versionId: "v", projectId: null, versionNumber: 2, supersededRequestIds: [] };
    expect(payload.safeParse(published).success).toBe(true);
    expect(payload.safeParse({ ...published, title: "Opening" }).success).toBe(false);
    expect(EVENT_CATALOGUE["script.converted"].payload.safeParse({ scriptId: "s", projectId: "p" }).success).toBe(true);
    for (const type of ["script.version_published", "script.converted"] as const) expect(destinationsFor(type)).toEqual([]);
  });

  it("lists the event types a queue receives, for replay", () => {
    expect(typesForQueue(REALTIME_ACCESS_QUEUE)).toEqual(["workspace.status_changed", "member.access_changed"]);
    expect(typesForQueue(EMAIL_QUEUE)).toEqual([
      "review.requested", "delivery.sent_to_client", "deliverable.delivered", "review.completed", "review.reviewers_amended", "workspace.storage_level_raised",
      "task.assigned", "comment.created", "comment.mentioned", "chat.message_created", "billing.invoice_issued", "billing.payment_confirmed", "billing.grace_reminder", "canvas.published",
    ]);
  });

  it("gives every consumer job the same ids, and every event job the evt- id", () => {
    for (const type of EVENT_TYPES) {
      for (const destination of destinationsFor(type)) {
        if (destination.queue !== TRANSCODE_QUEUE && destination.queue !== PREVIEW_QUEUE) expect(destination.jobId({ id: "7", payload: {} })).toBe("evt-7");
      }
    }
  });
});
