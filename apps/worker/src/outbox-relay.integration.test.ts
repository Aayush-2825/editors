/**
 * The A8 relay against Postgres (§6.4): a transcode request written with its
 * version reaches the queue once, through crashes, retries, poison and two
 * relays at once; and the encode claim that keeps two jobs off one version.
 */
import { enqueueTranscodeIn } from "@repo/commands";
import {
  createRepository,
  createTestDatabase,
  deliverables,
  eq,
  outboxEvents,
  projects,
  users,
  versions,
  workspaces,
  type DbClientHandle,
  type TestDatabase,
} from "@repo/db/testing";
import { relayOutboxOnce, type RelayQueue } from "@repo/events";
import { OUTBOX_MAX_ATTEMPTS } from "@repo/shared";
import { createFakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { databaseOutboxStore } from "./outbox-relay.js";
import { createVideoTranscodeProcessor, MAX_TRANSCODE_ATTEMPTS } from "./video/video-worker.js";

let database: TestDatabase;
let handle: DbClientHandle;
let next = 0;

const payloadFor = (versionId: string) => ({
  workspaceId: "a",
  assetId: "as-a",
  versionId,
  originalObjectKey: `workspaces/a/uploads/${versionId}/original`,
  previewPrefix: `workspaces/a/derived/${versionId}/p1`,
});

/** A processing version and its transcode request, written together as the upload command does. */
async function requested() {
  const n = ++next;
  const versionId = `v-${n}`;
  const repo = createRepository(handle.db).systemScope("a", "test: upload");
  await repo.transaction(async (tx) => {
    await tx.insert(versions).values({
      id: versionId,
      deliverableId: "as-a",
      versionNumber: n,
      originalKey: payloadFor(versionId).originalObjectKey,
      uploadedBy: "u1",
      processingStatus: "processing",
    });
    await enqueueTranscodeIn(tx, payloadFor(versionId));
  });
  const [event] = await handle.db.select().from(outboxEvents).where(eq(outboxEvents.aggregateId, versionId));
  return { versionId, eventId: String(event!.id) };
}

const eventRow = async (id: string) =>
  (await database.migrator.db.select().from(outboxEvents).where(eq(outboxEvents.id, BigInt(id))))[0]!;
/** Makes every pending or claimed row due now, as if its backoff or claim ran out. */
const makeDue = () => database.migrator.db.update(outboxEvents).set({ nextAttemptAt: new Date(0) });
/** Settles every row so a test sees only its own. */
const settleAll = () =>
  database.migrator.db.update(outboxEvents).set({ status: "published", claimedUntil: null });

function relay(add: RelayQueue["add"], log: (message: string) => void = () => undefined) {
  return relayOutboxOnce({
    store: databaseOutboxStore(handle.db),
    queue: (name) => (name === "video-transcode" ? { add } : undefined),
    log,
  });
}

beforeAll(async () => {
  database = await createTestDatabase("outbox_relay");
  handle = database.runtime;
  await handle.db.insert(users).values({ id: "u1", name: "Maya", email: "maya@starship.test" });
  await handle.db.insert(workspaces).values({ id: "a", name: "Studio a", slug: "studio-a" });
  await handle.db.insert(projects).values({ id: "p-a", workspaceId: "a", name: "Film" });
  await handle.db.insert(deliverables).values({ id: "as-a", workspaceId: "a", projectId: "p-a", name: "Cut" });
}, 60_000);
afterAll(async () => {
  await database?.drop();
});

describe("outbox relay", () => {
  it("adds the transcode job with jobId = versionId, publishes the event, and a second pass adds nothing", async () => {
    await settleAll();
    const { versionId, eventId } = await requested();
    const add = vi.fn(async () => undefined);
    expect(await relay(add)).toMatchObject({ claimed: 1, published: 1 });
    expect(add).toHaveBeenCalledWith("transcode", payloadFor(versionId), { jobId: versionId });
    expect(await eventRow(eventId)).toMatchObject({ status: "published", attempts: 1, claimedUntil: null });

    expect((await relay(add)).claimed).toBe(0);
    expect(add).toHaveBeenCalledTimes(1);
  });

  it("a failed publish goes back to pending with backoff, and is delivered on a later attempt", async () => {
    await settleAll();
    const { versionId, eventId } = await requested();
    const logged: string[] = [];
    expect(await relay(async () => { throw new Error("redis down"); }, (m) => logged.push(m))).toMatchObject({ retried: 1 });
    expect(logged.join()).toContain("redis down");
    const failed = await eventRow(eventId);
    expect(failed).toMatchObject({ status: "pending", attempts: 1, lastError: "redis down" });
    expect(failed.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());

    // Not due yet: nothing is claimed.
    const add = vi.fn(async () => undefined);
    expect((await relay(add)).claimed).toBe(0);
    await makeDue();
    expect(await relay(add)).toMatchObject({ published: 1 });
    expect(add).toHaveBeenCalledWith("transcode", payloadFor(versionId), { jobId: versionId });
    expect(await eventRow(eventId)).toMatchObject({ status: "published", attempts: 2, lastError: null });
  });

  it("a relay that crashes after claiming leaves the event to be taken again once the claim runs out", async () => {
    await settleAll();
    const { eventId } = await requested();
    // The crash: a claim that is never marked.
    await databaseOutboxStore(handle.db).claim({ limit: 10, claimSeconds: 30 });
    expect(await eventRow(eventId)).toMatchObject({ status: "claimed", attempts: 1 });
    const add = vi.fn(async () => undefined);
    expect((await relay(add)).claimed).toBe(0); // still claimed

    await makeDue();
    expect(await relay(add)).toMatchObject({ published: 1 });
    expect(await eventRow(eventId)).toMatchObject({ status: "published", attempts: 2 });
  });

  it("a crash between the queue add and the mark publishes again, and the queue's job id collapses it", async () => {
    await settleAll();
    const { versionId, eventId } = await requested();
    const jobs = new Set<string>();
    const add = vi.fn(async (_name: string, _data: unknown, options: { jobId: string }) => void jobs.add(options.jobId));
    const crashing = databaseOutboxStore(handle.db);
    await expect(
      relayOutboxOnce({
        store: { ...crashing, published: async () => { throw new Error("crash"); } },
        queue: () => ({ add }),
        log: () => undefined,
      }),
    ).rejects.toThrow("crash");
    await makeDue();
    await relay(add);
    expect(add).toHaveBeenCalledTimes(2);
    expect([...jobs]).toEqual([versionId]);
    expect((await eventRow(eventId)).status).toBe("published");
  });

  it("one failing event does not hold up the events behind it", async () => {
    await settleAll();
    const first = await requested();
    const second = await requested();
    const add = vi.fn(async (_n: string, _d: unknown, options: { jobId: string }) => {
      if (options.jobId === first.versionId) throw new Error("bad");
    });
    expect(await relay(add)).toMatchObject({ claimed: 2, published: 1, retried: 1 });
    expect((await eventRow(first.eventId)).status).toBe("pending");
    expect((await eventRow(second.eventId)).status).toBe("published");
  });

  it("dies after the last attempt, and an event claimed past the maximum dies before it is published", async () => {
    await settleAll();
    const spent = await requested();
    await database.migrator.db
      .update(outboxEvents)
      .set({ attempts: OUTBOX_MAX_ATTEMPTS - 1 })
      .where(eq(outboxEvents.id, BigInt(spent.eventId)));
    const logged: string[] = [];
    expect(await relay(async () => { throw new Error("still down"); }, (m) => logged.push(m))).toMatchObject({ dead: 1 });
    expect(await eventRow(spent.eventId)).toMatchObject({ status: "dead", attempts: OUTBOX_MAX_ATTEMPTS });
    expect(logged.join()).toMatch(/\[alert\].*still down/);

    const looping = await requested();
    await database.migrator.db
      .update(outboxEvents)
      .set({ attempts: OUTBOX_MAX_ATTEMPTS, status: "claimed", nextAttemptAt: new Date(0) })
      .where(eq(outboxEvents.id, BigInt(looping.eventId)));
    const add = vi.fn(async () => undefined);
    expect(await relay(add, (m) => logged.push(m))).toMatchObject({ dead: 1, published: 0 });
    expect(add).not.toHaveBeenCalled();
    expect(await eventRow(looping.eventId)).toMatchObject({ status: "dead", attempts: OUTBOX_MAX_ATTEMPTS + 1 });
  });

  it("a poison payload is dead at once, with an alert", async () => {
    await settleAll();
    const { eventId } = await requested();
    await database.migrator.db
      .update(outboxEvents)
      .set({ payload: { ...payloadFor("v-x"), workspaceId: "b" } })
      .where(eq(outboxEvents.id, BigInt(eventId)));
    const add = vi.fn(async () => undefined);
    const logged: string[] = [];
    expect(await relay(add, (m) => logged.push(m))).toMatchObject({ dead: 1 });
    expect(add).not.toHaveBeenCalled();
    expect((await eventRow(eventId)).status).toBe("dead");
    expect(logged.join()).toMatch(/\[alert\].*another workspace/);
  });

  it("two relays running at once hand each event over once", async () => {
    await settleAll();
    const events = await Promise.all([requested(), requested(), requested()]);
    const add = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    const [x, y] = await Promise.all([relay(add), relay(add)]);
    expect(x.published + y.published).toBe(3);
    expect(add).toHaveBeenCalledTimes(3);
    for (const { eventId } of events) expect((await eventRow(eventId)).status).toBe("published");
  });
});

describe("the encode claim", () => {
  const storage = createFakeStorage();
  const processorFor = () => createVideoTranscodeProcessor({ db: handle.db, storage, tmpRootDir: "tmp-relay-test" });
  const versionRow = async (id: string) => (await handle.db.select().from(versions).where(eq(versions.id, id)))[0]!;

  it("skips a trashed version without touching it", async () => {
    const { versionId } = await requested();
    await handle.db.update(versions).set({ deletedAt: new Date(), purgeAfter: new Date() }).where(eq(versions.id, versionId));
    const result = await processorFor()({ id: "j", data: payloadFor(versionId) });
    expect(result).toMatchObject({ skipped: true });
    expect((await versionRow(versionId)).transcodeAttempts).toBe(0);
  });

  it("a second job for a version another encode holds is delayed until the lease runs out", async () => {
    const { versionId } = await requested();
    const until = new Date(Date.now() + 60_000);
    await handle.db.update(versions).set({ transcodeClaimedUntil: until, transcodeAttempts: 1 }).where(eq(versions.id, versionId));
    const moveToDelayed = vi.fn(async () => undefined);
    await expect(processorFor()({ id: "j2", data: payloadFor(versionId), moveToDelayed }, "token")).rejects.toThrow();
    expect(moveToDelayed).toHaveBeenCalledWith(until.getTime() + 1_000, "token");
    expect((await versionRow(versionId)).transcodeAttempts).toBe(1);
  });

  it("two jobs starting at once on one version: exactly one encodes, the other is delayed", async () => {
    const { versionId } = await requested();
    // Stands in for the encode: count who gets past the claim, hold it a moment, then fail.
    const encoding = createFakeStorage();
    const fetched = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      throw new Error("no original in the fake store");
    });
    encoding.getObjectToFile = fetched;
    const processor = createVideoTranscodeProcessor({ db: handle.db, storage: encoding, tmpRootDir: "tmp-relay-test" });
    const moveToDelayed = vi.fn(async () => undefined);
    const results = await Promise.allSettled([
      processor({ id: "race-1", data: payloadFor(versionId), moveToDelayed }, "token-1"),
      processor({ id: "race-2", data: payloadFor(versionId), moveToDelayed }, "token-2"),
    ]);
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(moveToDelayed).toHaveBeenCalledTimes(1);
    const reasons = results.map((r) => (r.status === "rejected" ? (r.reason as Error).name : "fulfilled")).sort();
    expect(reasons).toEqual(["DelayedError", "Error"]);
    // One start was counted; the delayed job did not take the claim.
    expect((await versionRow(versionId)).transcodeAttempts).toBe(1);
  });

  it("an expired lease is a crashed encode and is taken over, counting the attempt", async () => {
    const { versionId } = await requested();
    await handle.db
      .update(versions)
      .set({ transcodeClaimedUntil: new Date(Date.now() - 1_000), transcodeAttempts: 1 })
      .where(eq(versions.id, versionId));
    // The fake storage has no original, so the encode fails after taking the claim.
    await expect(processorFor()({ id: "j3", data: payloadFor(versionId) })).rejects.toThrow();
    const row = await versionRow(versionId);
    expect(row).toMatchObject({ processingStatus: "failed", transcodeAttempts: 2, transcodeClaimedUntil: null });
    const failed = await handle.db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, versionId))
      .orderBy(outboxEvents.id);
    expect(failed.map((event) => event.type)).toEqual(["version.transcode_requested", "version.failed"]);
  });

  it("fails the version for good after the last attempt, with an alert", async () => {
    const { versionId } = await requested();
    await handle.db
      .update(versions)
      .set({ transcodeClaimedUntil: null, transcodeAttempts: MAX_TRANSCODE_ATTEMPTS })
      .where(eq(versions.id, versionId));
    const alerts = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(await processorFor()({ id: "j4", data: payloadFor(versionId) })).toMatchObject({ skipped: true });
      expect(alerts.mock.calls.flat().join()).toContain("[alert]");
    } finally {
      alerts.mockRestore();
    }
    expect(await versionRow(versionId)).toMatchObject({ processingStatus: "failed", transcodeError: expect.stringContaining("gave up") });
  });
});
