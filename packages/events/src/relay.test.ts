import { OUTBOX_MAX_ATTEMPTS } from "@repo/shared";
import { describe, expect, it, vi } from "vitest";
import { relayOutboxOnce, type OutboxStore, type RelayEvent, type RelayQueue } from "./relay.js";

const transcode = (over: Partial<RelayEvent> = {}): RelayEvent => ({
  id: "7",
  workspaceId: "ws-a",
  type: "version.transcode_requested",
  schemaVersion: 1,
  aggregateType: "version",
  aggregateId: "v-1",
  aggregateSeq: 0,
  actor: { kind: "system", id: "transcode_requested" },
  payload: { workspaceId: "ws-a", assetId: "d-1", versionId: "v-1", originalObjectKey: "k", previewPrefix: "p" },
  attempts: 1,
  occurredAt: new Date("2026-12-01T00:00:00Z"),
  ...over,
});

function fakeStore(events: RelayEvent[]) {
  const calls = { published: [] as string[], failed: [] as string[], dead: [] as [string, string][] };
  const store: OutboxStore = {
    claim: vi.fn(async () => events),
    published: vi.fn(async (ids) => void calls.published.push(...ids)),
    failed: vi.fn(async (event) => {
      calls.failed.push(event.id);
      return event.attempts >= OUTBOX_MAX_ATTEMPTS ? "dead" : "pending";
    }),
    dead: vi.fn(async (id, error) => void calls.dead.push([id, error])),
  };
  return { store, calls };
}

const queueOf = (add: RelayQueue["add"]) => (name: string) => (name === "video-transcode" ? { add } : undefined);

describe("relayOutboxOnce", () => {
  it("adds the transcode job with jobId = versionId and marks the event published", async () => {
    const { store, calls } = fakeStore([transcode()]);
    const add = vi.fn(async () => undefined);
    expect(await relayOutboxOnce({ store, queue: queueOf(add), log: () => undefined })).toEqual({
      claimed: 1, published: 1, retried: 0, dead: 0,
    });
    expect(add).toHaveBeenCalledWith("transcode", transcode().payload, { jobId: "v-1" });
    expect(calls.published).toEqual(["7"]);
  });

  it("sends a queue failure back for a retry, and the events behind it still go", async () => {
    const { store, calls } = fakeStore([
      transcode({ id: "1", payload: { ...transcode().payload, versionId: "v-bad" } }),
      transcode({ id: "2" }),
    ]);
    const add = vi.fn(async (_n: string, _d: unknown, o: { jobId: string }) => {
      if (o.jobId === "v-bad") throw new Error("redis down");
    });
    const logged: string[] = [];
    const result = await relayOutboxOnce({ store, queue: queueOf(add), log: (m) => logged.push(m) });
    expect(result).toMatchObject({ published: 1, retried: 1, dead: 0 });
    expect(calls.failed).toEqual(["1"]);
    expect(calls.published).toEqual(["2"]);
    expect(logged.join()).toContain("redis down");
    expect(logged.join()).not.toContain("[alert]");
  });

  it("alerts when the last attempt fails", async () => {
    const { store } = fakeStore([transcode({ attempts: OUTBOX_MAX_ATTEMPTS })]);
    const logged: string[] = [];
    const result = await relayOutboxOnce({
      store,
      queue: queueOf(async () => { throw new Error("still down"); }),
      log: (m) => logged.push(m),
    });
    expect(result.dead).toBe(1);
    expect(logged.join()).toMatch(/\[alert\].*still down/);
  });

  it("kills an event claimed more than the maximum before publishing it (a crash loop)", async () => {
    const { store, calls } = fakeStore([transcode({ attempts: OUTBOX_MAX_ATTEMPTS + 1 })]);
    const add = vi.fn(async () => undefined);
    const logged: string[] = [];
    expect((await relayOutboxOnce({ store, queue: queueOf(add), log: (m) => logged.push(m) })).dead).toBe(1);
    expect(add).not.toHaveBeenCalled();
    expect(calls.dead[0]![0]).toBe("7");
    expect(logged.join()).toContain("[alert]");
  });

  it.each([
    ["an unknown type", { type: "version.exploded" }, "unknown event type"],
    ["an unknown schema version", { schemaVersion: 2 }, "schema version 2"],
    ["the wrong aggregate", { aggregateType: "task" }, "belongs to version"],
    ["another workspace's payload", { payload: { ...transcode().payload, workspaceId: "ws-b" } }, "another workspace"],
    ["a missing field", { payload: { ...transcode().payload, versionId: undefined } }, "versionId"],
    ["an empty field", { payload: { ...transcode().payload, previewPrefix: "" } }, "previewPrefix"],
    ["an extra field", { payload: { ...transcode().payload, extra: 1 } }, "extra"],
  ] as const)("never publishes %s: dead with an alert", async (_name, over, mention) => {
    const { store, calls } = fakeStore([transcode(over as Partial<RelayEvent>)]);
    const add = vi.fn(async () => undefined);
    const logged: string[] = [];
    await relayOutboxOnce({ store, queue: queueOf(add), log: (m) => logged.push(m) });
    expect(add).not.toHaveBeenCalled();
    expect(calls.dead).toHaveLength(1);
    expect(calls.dead[0]![1]).toContain(mention);
    expect(logged.join()).toContain("[alert]");
    expect(calls.published).toEqual([]);
  });

  it("publishes an event with no subscribers yet (A8b consumers subscribe later)", async () => {
    const event: RelayEvent = {
      ...transcode(),
      type: "share_link.revoked",
      aggregateType: "share_link",
      aggregateId: "sl-1",
      payload: { shareLinkId: "sl-1", projectId: null },
    };
    const { store, calls } = fakeStore([event]);
    expect((await relayOutboxOnce({ store, queue: () => undefined, log: () => undefined })).published).toBe(1);
    expect(calls.published).toEqual(["7"]);
  });
});
