import {
  createTestDatabase,
  eq,
  projects,
  uploadReservations,
  uploadSessions,
  users,
  workspaces,
  auditLogs,
  type DbClientHandle,
  type TestDatabase,
} from "@repo/db/testing";
import { buildUploadObjectKey } from "@repo/storage";
import { createFakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CLEANUP_ALERT_ATTEMPTS, reviveUploadCleanups, runUploadJanitor } from "./upload-janitor.js";

let database: TestDatabase;
let handle: DbClientHandle;
const HOUR = 3_600_000;
const sid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

async function session(n: number, over: Partial<typeof uploadSessions.$inferInsert> = {}, ws = "a") {
  const id = sid(n);
  const objectKey = buildUploadObjectKey(ws, id);
  await handle.db.insert(uploadReservations).values({
    id,
    workspaceId: ws,
    createdById: "u1",
    objectKey,
    reservedBytes: 10,
    expiresAt: new Date(Date.now() - HOUR),
  });
  await handle.db.insert(uploadSessions).values({
    id,
    workspaceId: ws,
    userId: "u1",
    intent: "new_deliverable",
    newDeliverableName: "Cut",
    projectId: `p-${ws}`,
    objectKey,
    sizeBytes: 10,
    reservationId: id,
    fileName: "cut.mp4",
    contentType: "video/mp4",
    partSizeBytes: 33_554_432,
    expiresAt: new Date(Date.now() - HOUR),
    ...over,
  });
  return { id, objectKey };
}

beforeAll(async () => {
  database = await createTestDatabase("janitor");
  handle = database.runtime;
  await handle.db.insert(users).values({ id: "u1", name: "Maya", email: "maya@starship.test" });
  for (const ws of ["a", "b"]) {
    await handle.db.insert(workspaces).values({ id: ws, name: `Studio ${ws}`, slug: `studio-${ws}` });
    await handle.db.insert(projects).values({ id: `p-${ws}`, workspaceId: ws, name: "Film" });
  }
}, 60_000);
afterAll(async () => {
  await database?.drop();
});

describe("upload janitor", () => {
  it("expires an abandoned session, frees its reservation, audits it, and removes its storage; a second run does nothing", async () => {
    const storage = createFakeStorage();
    const { id, objectKey } = await session(1, { s3UploadId: "mpu-1" });
    storage.finalize(objectKey, { contentLength: 10 });
    storage.startMultipart(objectKey, "mpu-1");
    const fresh = await session(2, { expiresAt: new Date(Date.now() + HOUR) });

    const first = await runUploadJanitor(handle.db, storage);
    expect(first).toMatchObject({ expired: 1, failed: 0 });
    const [row] = await handle.db.select().from(uploadSessions).where(eq(uploadSessions.id, id));
    expect(row).toMatchObject({ status: "expired" });
    expect(row!.storageCleanedAt).not.toBeNull();
    const [reservation] = await handle.db.select().from(uploadReservations).where(eq(uploadReservations.id, id));
    expect(reservation!.status).toBe("expired");
    expect(storage.deleted).toEqual([objectKey]);
    expect(storage.aborted.map((a) => a.uploadId)).toEqual(["mpu-1"]);
    const audit = await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, id));
    expect(audit.map((a) => [a.action, a.actorUserId])).toEqual([["upload.expired", null]]);
    expect(audit[0]!.metadata.actor).toEqual({ kind: "system", id: "upload_expired" });
    const [still] = await handle.db.select().from(uploadSessions).where(eq(uploadSessions.id, fresh.id));
    expect(still!.status).toBe("open");

    expect(await runUploadJanitor(handle.db, storage)).toEqual({ expired: 0, cleaned: 0, failed: 0, stuck: 0 });
    expect(storage.deleted).toEqual([objectKey]);
  });

  it("retries storage cleanup for an aborted session whose cleanup failed, after a backoff", async () => {
    const storage = createFakeStorage();
    const { id, objectKey } = await session(3, { status: "aborted" });
    storage.finalize(objectKey, { contentLength: 10 });
    const real = storage.deleteObjects;
    storage.deleteObjects = async () => {
      throw new Error("storage down");
    };
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await runUploadJanitor(handle.db, storage)).toMatchObject({ failed: 1, cleaned: 0, stuck: 0 });
    errors.mockRestore();
    const [pending] = await handle.db.select().from(uploadSessions).where(eq(uploadSessions.id, id));
    expect(pending).toMatchObject({ storageCleanedAt: null, cleanupAttempts: 1, cleanupDeadAt: null });
    expect(pending!.cleanupNextAttemptAt!.getTime()).toBeGreaterThan(Date.now());

    storage.deleteObjects = real;
    // Not due yet; once the backoff has passed it is cleaned.
    expect(await runUploadJanitor(handle.db, storage)).toMatchObject({ cleaned: 0, failed: 0 });
    expect(await runUploadJanitor(handle.db, storage, new Date(Date.now() + 10 * 60_000))).toMatchObject({ cleaned: 1, failed: 0 });
    expect(storage.deleted).toEqual([objectKey]);
  });

  it("raises an alert after the tenth failure, and still tries once a day until it is done", async () => {
    const storage = createFakeStorage();
    const { id, objectKey } = await session(6, { status: "aborted", cleanupAttempts: CLEANUP_ALERT_ATTEMPTS - 1 });
    storage.finalize(objectKey, { contentLength: 10 });
    const real = storage.deleteObjects;
    storage.deleteObjects = async () => {
      throw new Error("storage down");
    };
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let now = Date.now();
    try {
      for (let attempts = CLEANUP_ALERT_ATTEMPTS; attempts < CLEANUP_ALERT_ATTEMPTS + 3; attempts++) {
        errors.mockClear();
        expect(await runUploadJanitor(handle.db, storage, new Date(now))).toMatchObject({ failed: 1, stuck: 1 });
        expect(errors.mock.calls.flat().join()).toMatch(new RegExp(`\\[alert\\].*failed ${attempts} times`));
        const [row] = await handle.db.select().from(uploadSessions).where(eq(uploadSessions.id, id));
        expect(row).toMatchObject({ cleanupAttempts: attempts, storageCleanedAt: null, cleanupDeadAt: null });
        // Not before its time, and never more than a day away.
        expect(await runUploadJanitor(handle.db, storage, new Date(now + HOUR))).toMatchObject({ failed: 0 });
        now += 24 * HOUR;
      }
    } finally {
      errors.mockRestore();
    }
    storage.deleteObjects = real;
    expect(await runUploadJanitor(handle.db, storage, new Date(now))).toMatchObject({ cleaned: 1, failed: 0 });
    expect(storage.deleted).toEqual([objectKey]);
  });

  it("takes up again what an earlier janitor had given up", async () => {
    const storage = createFakeStorage();
    const [ours, theirs] = [
      await session(7, { status: "expired", cleanupAttempts: 10, cleanupDeadAt: new Date(), cleanupNextAttemptAt: new Date(Date.now() + 17 * HOUR) }),
      await session(8, { status: "aborted", cleanupAttempts: 10, cleanupDeadAt: new Date() }, "b"),
    ];
    for (const { objectKey } of [ours, theirs]) storage.finalize(objectKey, { contentLength: 10 });
    expect(await runUploadJanitor(handle.db, storage)).toMatchObject({ cleaned: 0 });
    expect(await reviveUploadCleanups(handle.db)).toBe(2);
    expect(await runUploadJanitor(handle.db, storage)).toMatchObject({ cleaned: 2 });
    expect(storage.deleted.sort()).toEqual([ours.objectKey, theirs.objectKey].sort());
    expect(await reviveUploadCleanups(handle.db)).toBe(0);
  });

  it("never touches a key outside the session's own prefix, even if the row holds one", async () => {
    const storage = createFakeStorage();
    const victim = buildUploadObjectKey("b", sid(99));
    storage.finalize(victim, { contentLength: 10 });
    const { id } = await session(4, { status: "aborted", objectKey: victim });
    const result = await runUploadJanitor(handle.db, storage);
    expect(result.failed).toBe(1);
    expect(storage.deleted).toEqual([]);
    expect(storage.aborted).toEqual([]);
    expect(storage.objects.has(victim)).toBe(true);
    const [row] = await handle.db.select().from(uploadSessions).where(eq(uploadSessions.id, id));
    expect(row!.storageCleanedAt).toBeNull();
    // Park it so later tests are not affected.
    await handle.db.update(uploadSessions).set({ storageCleanedAt: new Date() }).where(eq(uploadSessions.id, id));
  });

  it("does not expire a session a complete finished first", async () => {
    const storage = createFakeStorage();
    const { id } = await session(5, { status: "completed" });
    expect(await runUploadJanitor(handle.db, storage)).toMatchObject({ expired: 0 });
    const [row] = await handle.db.select().from(uploadSessions).where(eq(uploadSessions.id, id));
    expect(row!.status).toBe("completed");
  });
});
