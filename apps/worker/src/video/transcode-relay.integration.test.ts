/** The A7a relay: a transcode request written with the version reaches the queue exactly once. */
import {
  createTestDatabase,
  deliverables,
  eq,
  inArray,
  outboxEvents,
  projects,
  users,
  versions,
  workspaces,
  type DbClientHandle,
  type TestDatabase,
} from "@repo/db/testing";
import { createFakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { relayTranscodeRequests } from "./transcode-relay.js";
import { createVideoTranscodeProcessor } from "./video-worker.js";

let database: TestDatabase;
let handle: DbClientHandle;

const payload = (n: number) => ({
  workspaceId: "a",
  assetId: "as-a",
  versionId: `v-${n}`,
  originalObjectKey: `workspaces/a/uploads/${n}/original`,
  previewPrefix: `workspaces/a/derived/v-${n}/p1`,
});

async function request(n: number) {
  await handle.db.insert(versions).values({
    id: `v-${n}`,
    workspaceId: "a",
    deliverableId: "as-a",
    versionNumber: n,
    originalKey: `workspaces/a/uploads/${n}/original`,
    uploadedBy: "u1",
    processingStatus: "processing",
  });
  await handle.db.insert(outboxEvents).values({
    id: `ev-${n}`,
    workspaceId: "a",
    eventType: "version.transcode_requested",
    idempotencyKey: `transcode:v-${n}`,
    payload: payload(n),
  });
}

beforeAll(async () => {
  database = await createTestDatabase("relay");
  handle = database.runtime;
  await handle.db.insert(users).values({ id: "u1", name: "Maya", email: "maya@starship.test" });
  await handle.db.insert(workspaces).values({ id: "a", name: "Studio a", slug: "studio-a" });
  await handle.db.insert(projects).values({ id: "p-a", workspaceId: "a", name: "Film" });
  await handle.db.insert(deliverables).values({ id: "as-a", workspaceId: "a", projectId: "p-a", name: "Cut" });
}, 60_000);
afterAll(async () => {
  await database?.drop();
});

describe("transcode relay", () => {
  it("adds the job with jobId = versionId, marks it processed, and a second pass adds nothing", async () => {
    await request(1);
    const add = vi.fn(async () => undefined);
    expect(await relayTranscodeRequests(handle.db, { add } as never)).toBe(1);
    expect(add).toHaveBeenCalledWith("transcode", payload(1), { jobId: "v-1" });
    const [row] = await handle.db.select().from(outboxEvents).where(eq(outboxEvents.id, "ev-1"));
    expect(row!.processedAt).not.toBeNull();

    expect(await relayTranscodeRequests(handle.db, { add } as never)).toBe(0);
    expect(add).toHaveBeenCalledTimes(1);
  });

  it("leaves the request pending when Redis fails, and delivers it once Redis is back (crash after commit)", async () => {
    await request(2);
    const down = vi.fn(async () => {
      throw new Error("redis down");
    });
    const logged: string[] = [];
    expect(await relayTranscodeRequests(handle.db, { add: down } as never, (m) => logged.push(m))).toBe(0);
    expect(logged.join()).toContain("redis down");
    const [pending] = await handle.db.select().from(outboxEvents).where(eq(outboxEvents.id, "ev-2"));
    expect(pending!.processedAt).toBeNull();

    const up = vi.fn(async () => undefined);
    expect(await relayTranscodeRequests(handle.db, { add: up } as never)).toBe(1);
    expect(up).toHaveBeenCalledWith("transcode", payload(2), { jobId: "v-2" });
  });

  it("one failing row does not block the rows behind it", async () => {
    await request(5);
    await request(6);
    const add = vi.fn(async (_name: string, _data: unknown, opts: { jobId: string }) => {
      if (opts.jobId === "v-5") throw new Error("bad payload");
    });
    const logged: string[] = [];
    expect(await relayTranscodeRequests(handle.db, { add } as never, (m) => logged.push(m))).toBe(1);
    expect(logged).toHaveLength(1);
    const rows = await handle.db.select().from(outboxEvents).where(inArray(outboxEvents.id, ["ev-5", "ev-6"]));
    expect(rows.map((r) => [r.id, r.processedAt !== null]).sort()).toEqual([["ev-5", false], ["ev-6", true]]);
    // The failing one is retried on the next pass, and only it.
    add.mockClear();
    await relayTranscodeRequests(handle.db, { add } as never, () => undefined);
    expect(add).toHaveBeenCalledTimes(1);
    expect(add.mock.calls[0]![2]).toEqual({ jobId: "v-5" });
    await handle.db.update(outboxEvents).set({ processedAt: new Date() }).where(eq(outboxEvents.id, "ev-5"));
  });

  it.each([
    ["another workspace's payload", { workspaceId: "b" }, "workspace"],
    ["a missing version id", { versionId: undefined }, "versionId"],
    ["a non-string original key", { originalObjectKey: 7 }, "originalObjectKey"],
    ["an empty prefix", { previewPrefix: "" }, "previewPrefix"],
  ])("never queues %s, and leaves the row pending", async (_name, patch, mention) => {
    const n = 20 + Math.floor(Math.random() * 1000);
    await handle.db.insert(versions).values({
      id: `v-${n}`, workspaceId: "a", deliverableId: "as-a", versionNumber: n,
      originalKey: `workspaces/a/uploads/${n}/original`, uploadedBy: "u1", processingStatus: "processing",
    });
    await handle.db.insert(outboxEvents).values({
      id: `ev-${n}`, workspaceId: "a", eventType: "version.transcode_requested",
      idempotencyKey: `transcode:v-${n}`, payload: { ...payload(n), ...patch },
    });
    const add = vi.fn(async () => undefined);
    const logged: string[] = [];
    expect(await relayTranscodeRequests(handle.db, { add } as never, (m) => logged.push(m))).toBe(0);
    expect(add).not.toHaveBeenCalled();
    expect(logged.join()).toContain(mention);
    const [row] = await handle.db.select().from(outboxEvents).where(eq(outboxEvents.id, `ev-${n}`));
    expect(row!.processedAt).toBeNull();
    await handle.db.update(outboxEvents).set({ processedAt: new Date() }).where(eq(outboxEvents.id, `ev-${n}`));
  });

  it("two relays running at once hand a request over once", async () => {
    await request(3);
    const add = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    const [x, y] = await Promise.all([
      relayTranscodeRequests(handle.db, { add } as never),
      relayTranscodeRequests(handle.db, { add } as never),
    ]);
    expect(x + y).toBe(1);
    expect(add).toHaveBeenCalledTimes(1);
  });
});

describe("startProcessing", () => {
  it("skips a trashed version without touching it", async () => {
    await request(7);
    await handle.db.update(versions).set({ deletedAt: new Date() }).where(eq(versions.id, "v-7"));
    const storage = createFakeStorage();
    const process = createVideoTranscodeProcessor({ db: handle.db, storage, tmpRootDir: "tmp-relay-test" });
    const result = await process({ id: "j", data: payload(7) });
    expect(result).toMatchObject({ skipped: true });
  });
});
