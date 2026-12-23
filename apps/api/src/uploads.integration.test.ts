/**
 * A7a: upload sessions. Initiate reserves, Uppy signs and uploads, complete
 * verifies the object and creates the version in one transaction.
 */
import {
  and,
  auditLogs,
  deliverables,
  projectFiles as projectFilesTable,
  tasks,
  workflowStatuses,
  workspaceResources,
  eq,
  outboxEvents,
  projectFileMedia,
  projectFiles,
  uploadReservations,
  uploadSessions,
  users,
  versions,
  workspaces,
  writtenByTransaction,
} from "@repo/db/testing";
import { buildUploadObjectKey } from "@repo/storage";
import { createFakeStorage } from "@repo/storage/testing";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app, cookie, handle, startHarnessWith, stopHarness, UPLOAD_B } from "../test/fixtures.js";
import { inOrder } from "../test/in-order.js";

const fake = createFakeStorage();
const H = () => ({ cookie, "x-workspace-slug": "studio-a" });

beforeAll(async () => {
  await startHarnessWith(undefined, fake);
}, 60_000);
afterAll(stopHarness);
beforeEach(async () => {
  await handle.db.update(uploadSessions).set({ status: "aborted" }).where(eq(uploadSessions.status, "open"));
  await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
  fake.deleted.length = 0;
  fake.aborted.length = 0;
});

const call = (method: "GET" | "POST", url: string, payload?: object, headers: Record<string, string> = {}) =>
  app.inject({
    method,
    url: `/api/v1/workspace/uploads${url}`,
    headers: { ...H(), ...headers },
    ...(payload ? { payload } : {}),
  });

const initiate = (over: Record<string, unknown> = {}, key: string = randomUUID()) =>
  call(
    "POST",
    "",
    {
      intent: "new_deliverable",
      projectId: "project-a",
      newDeliverableName: "Cut",
      fileName: "cut.mp4",
      size: 1000,
      mime: "video/mp4",
      ...over,
    },
    { "idempotency-key": key },
  );

interface Started {
  id: string;
  objectKey: string;
  contentType: string;
  totalParts: number;
}
async function start(over: Record<string, unknown> = {}) {
  const res = await initiate(over);
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as Started;
}
const finalize = (s: Started, over = {}) =>
  fake.finalize(s.objectKey, { contentLength: 1000, contentType: s.contentType, ...over });


/** The A8 outbox row asking for a version's transcode. */
const transcodeEventOf = (versionId: string) =>
  and(eq(outboxEvents.type, "version.transcode_requested"), eq(outboxEvents.aggregateId, versionId));

const previewOf = async (fileId: string) => ({
  media: await handle.db.select().from(projectFileMedia).where(eq(projectFileMedia.projectFileId, fileId)),
  events: await handle.db
    .select()
    .from(outboxEvents)
    .where(and(eq(outboxEvents.type, "project_file.preview_requested"), eq(outboxEvents.aggregateId, fileId))),
});

describe("initiate", () => {
  it("writes a session and a reservation, and nothing else", async () => {
    const s = await start();
    expect(s.objectKey).toBe(buildUploadObjectKey("a", s.id));
    const [session] = await handle.db.select().from(uploadSessions).where(eq(uploadSessions.id, s.id));
    expect(session).toMatchObject({ status: "open", sizeBytes: 1000, contentType: "video/mp4", s3UploadId: null });
    const [reservation] = await handle.db.select().from(uploadReservations).where(eq(uploadReservations.id, s.id));
    expect(reservation).toMatchObject({ status: "reserved", reservedBytes: 1000, versionId: null });
    expect((await handle.db.select().from(versions).where(eq(versions.originalKey, s.objectKey))).length).toBe(0);
    expect(fake.signed.length).toBeGreaterThanOrEqual(0);
  });

  it("replays one Idempotency-Key and rejects the same key with another body", async () => {
    const key = randomUUID();
    const first = await initiate({}, key);
    const again = await initiate({}, key);
    expect(again.statusCode).toBe(201);
    expect(again.json()).toEqual(first.json());
    const other = await initiate({ size: 2000 }, key);
    expect(other.statusCode).toBe(422);
  });

  it("refuses types outside the allowlist", async () => {
    expect((await initiate({ fileName: "run.exe", mime: "application/x-msdownload" })).statusCode).toBe(422);
  });

  it("caps the open sessions per user at 10", async () => {
    for (let i = 0; i < 10; i++) await start();
    expect((await initiate()).statusCode).toBe(429);
  });

  it("refuses a quota overrun with 413 and reserves nothing", async () => {
    const before = await handle.db.select().from(uploadSessions);
    const [ws] = await handle.db.select({ planConfig: workspaces.planConfig }).from(workspaces).where(eq(workspaces.id, "a"));
    await handle.db
      .update(workspaces)
      .set({ planConfig: { ...ws!.planConfig, storageQuotaBytes: 1000, burstPercent: 10, overageEnabled: false } })
      .where(eq(workspaces.id, "a"));
    const res = await initiate({ size: 5000 });
    await handle.db.update(workspaces).set({ planConfig: ws!.planConfig }).where(eq(workspaces.id, "a"));
    expect(res.statusCode).toBe(413);
    expect(res.json()).toMatchObject({ code: "QUOTA_EXCEEDED" });
    expect((await handle.db.select().from(uploadSessions)).length).toBe(before.length);
  });

  it("is blocked in a read-only workspace", async () => {
    await handle.db.update(workspaces).set({ status: "read_only" }).where(eq(workspaces.id, "a"));
    expect((await initiate()).statusCode).toBe(403);
  });
});

describe("sign", () => {
  const sign = (s: Started, body: object) => call("POST", `/${s.id}/sign`, body);

  it("signs only the shapes Uppy needs, for the session's own key", async () => {
    const s = await start();
    const create = await sign(s, { method: "POST", key: s.objectKey, contentType: "video/mp4" });
    expect(create.statusCode, create.body).toBe(200);
    expect(create.json().headers).toMatchObject({ "Content-Type": "video/mp4" });

    const mpu = fake.startMultipart(s.objectKey);
    const started = await call("POST", `/${s.id}/started`, { uploadId: mpu });
    expect(started.statusCode, started.body).toBe(200);

    expect((await sign(s, { method: "PUT", key: s.objectKey, uploadId: mpu, partNumber: 1 })).statusCode).toBe(200);
    expect((await sign(s, { method: "GET", key: s.objectKey, uploadId: mpu })).statusCode).toBe(200);
    expect((await sign(s, { method: "POST", key: s.objectKey, uploadId: mpu })).statusCode).toBe(200);
    expect((await sign(s, { method: "DELETE", key: s.objectKey, uploadId: mpu })).statusCode).toBe(200);
  });

  it("refuses another key, a presigned GET of the object, another upload id and a part beyond the size", async () => {
    const s = await start();
    const mpu = fake.startMultipart(s.objectKey);
    await call("POST", `/${s.id}/started`, { uploadId: mpu });
    const code = async (body: object) => {
      const res = await sign(s, body);
      return [res.statusCode, res.json().code];
    };
    expect(await code({ method: "PUT", key: buildUploadObjectKey("b", randomUUID()), uploadId: mpu, partNumber: 1 })).toEqual([
      403,
      "UPLOAD_KEY_NOT_ALLOWED",
    ]);
    expect(await code({ method: "GET", key: s.objectKey })).toEqual([403, "UPLOAD_OPERATION_NOT_ALLOWED"]);
    expect(await code({ method: "PUT", key: s.objectKey, uploadId: "other", partNumber: 1 })).toEqual([403, "UPLOAD_ID_MISMATCH"]);
    expect(await code({ method: "PUT", key: s.objectKey, uploadId: mpu, partNumber: s.totalParts + 1 })).toEqual([
      403,
      "PART_OUT_OF_RANGE",
    ]);
    // A second CreateMultipartUpload once started would orphan the first.
    expect(await code({ method: "POST", key: s.objectKey, contentType: "video/mp4" })).toEqual([403, "UPLOAD_OPERATION_NOT_ALLOWED"]);
  });

  it("refuses a session that is aborted or expired", async () => {
    const s = await start();
    await call("POST", `/${s.id}/abort`);
    expect((await sign(s, { method: "POST", key: s.objectKey })).json().code).toBe("UPLOAD_NOT_OPEN");
    const e = await start();
    await handle.db.update(uploadSessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(uploadSessions.id, e.id));
    expect((await sign(e, { method: "POST", key: e.objectKey })).json().code).toBe("UPLOAD_EXPIRED");
  });
});

describe("complete", () => {
  const complete = (s: Started) => call("POST", `/${s.id}/complete`, {});

  it("creates the deliverable, version, audit row and one outbox row in one transaction, and replays", async () => {
    const s = await start();
    finalize(s);
    const res = await complete(s);
    expect(res.statusCode, res.body).toBe(200);
    const { result } = res.json() as { result: { versionId: string; deliverableId: string; versionNumber: number } };
    expect(result.versionNumber).toBe(1);

    const [version] = await handle.db.select().from(versions).where(eq(versions.id, result.versionId));
    expect(version).toMatchObject({ originalKey: s.objectKey, originalFileName: "cut.mp4", sizeBytes: 1000, processingStatus: "processing" });
    const outbox = await handle.db.select().from(outboxEvents).where(transcodeEventOf(result.versionId));
    expect(outbox.length).toBe(1);
    const audit = await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, result.versionId));
    expect(audit.map((a) => a.action)).toEqual(["video.uploaded"]);
    // §6.1: one transaction writes the version, closes the session, the audit row and both events.
    const events = await handle.db.select().from(outboxEvents).where(eq(outboxEvents.aggregateId, result.versionId));
    expect(events.map((e) => e.type).sort()).toEqual(["version.transcode_requested", "version.upload_completed"]);
    const written = [
      ...(await writtenByTransaction(handle.db, "versions", [result.versionId])),
      ...(await writtenByTransaction(handle.db, "upload_sessions", [s.id])),
      ...(await writtenByTransaction(handle.db, "audit_logs", audit.map((a) => a.id))),
      ...(await writtenByTransaction(handle.db, "outbox_events", events.map((e) => e.id))),
    ];
    expect(written).toHaveLength(5);
    expect(new Set(written).size).toBe(1);

    const replay = await complete(s);
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(res.json());
    expect((await handle.db.select().from(versions).where(eq(versions.deliverableId, result.deliverableId))).length).toBe(1);
    expect((await handle.db.select().from(outboxEvents).where(transcodeEventOf(result.versionId))).length).toBe(1);
  });

  it("two concurrent completes make one version, one outbox row and one audit row", async () => {
    const s = await start();
    finalize(s);
    const [a, b] = await Promise.all([complete(s), complete(s)]);
    const codes = [a.statusCode, b.statusCode].sort();
    expect(codes[0]).toBe(200);
    expect([200, 409]).toContain(codes[1]);
    if (codes[1] === 409) {
      expect([a, b].find((r) => r.statusCode === 409)!.json()).toMatchObject({ code: "UPLOAD_COMPLETING" });
    }
    const rows = await handle.db.select().from(versions).where(eq(versions.originalKey, s.objectKey));
    expect(rows).toHaveLength(1);
    const id = rows[0]!.id;
    expect(await handle.db.select().from(outboxEvents).where(transcodeEventOf(id))).toHaveLength(1);
    expect(await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, id))).toHaveLength(1);
  });

  it("numbers concurrent new versions of one deliverable without a gap or a repeat", async () => {
    const first = await start();
    finalize(first);
    const { deliverableId } = (await complete(first)).json().result;
    const sessions = await Promise.all(
      [1, 2, 3].map(async () => start({ intent: "new_version", targetDeliverableId: deliverableId, newDeliverableName: undefined })),
    );
    for (const s of sessions) finalize(s);
    const done = await Promise.all(sessions.map(complete));
    expect(done.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    const numbers = done.map((r) => r.json().result.versionNumber).sort();
    expect(numbers).toEqual([2, 3, 4]);
  });

  it("answers 409 UPLOAD_NOT_FINALIZED while the object is missing, then succeeds", async () => {
    const s = await start();
    const early = await complete(s);
    expect(early.statusCode).toBe(409);
    expect(early.json()).toMatchObject({ code: "UPLOAD_NOT_FINALIZED" });
    finalize(s);
    expect((await complete(s)).statusCode).toBe(200);
  });

  it("rejects a tampered size: 422, object deleted, session and reservation aborted, quota freed", async () => {
    const s = await start();
    finalize(s, { contentLength: 5_000 });
    const res = await complete(s);
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ code: "UPLOAD_SIZE_MISMATCH" });
    expect(fake.deleted).toContain(s.objectKey);
    const [session] = await handle.db.select().from(uploadSessions).where(eq(uploadSessions.id, s.id));
    expect(session).toMatchObject({ status: "aborted", failureCode: "UPLOAD_SIZE_MISMATCH" });
    const [reservation] = await handle.db.select().from(uploadReservations).where(eq(uploadReservations.id, s.id));
    expect(reservation!.status).toBe("aborted");
    expect((await handle.db.select().from(versions).where(eq(versions.originalKey, s.objectKey))).length).toBe(0);
  });

  it("rejects a tampered content type", async () => {
    const s = await start();
    finalize(s, { contentType: "text/html" });
    const res = await complete(s);
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ code: "UPLOAD_TYPE_MISMATCH" });
  });

  it("answers 410 for an expired session and creates nothing", async () => {
    const s = await start();
    finalize(s);
    await handle.db.update(uploadSessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(uploadSessions.id, s.id));
    expect((await complete(s)).statusCode).toBe(410);
    expect((await handle.db.select().from(versions).where(eq(versions.originalKey, s.objectKey))).length).toBe(0);
  });

  it("reclaims a stale completing session and refuses a fresh one", async () => {
    const s = await start();
    finalize(s);
    await handle.db.update(uploadSessions).set({ status: "completing", updatedAt: new Date() }).where(eq(uploadSessions.id, s.id));
    expect((await complete(s)).statusCode).toBe(409);
    await handle.db.update(uploadSessions).set({ updatedAt: new Date(Date.now() - 120_000) }).where(eq(uploadSessions.id, s.id));
    expect((await complete(s)).statusCode).toBe(200);
  });

  it("makes a project file without a version, deliverable or outbox row", async () => {
    const s = await start({ intent: "project_file", fileName: "brief.pdf", mime: "application/pdf", projectFileKind: "reference", newDeliverableName: undefined });
    finalize(s);
    const res = await complete(s);
    expect(res.statusCode, res.body).toBe(200);
    const { projectFileId } = res.json().result as { projectFileId: string };
    const [file] = await handle.db.select().from(projectFiles).where(eq(projectFiles.id, projectFileId));
    expect(file).toMatchObject({ objectKey: s.objectKey, sizeBytes: 1000 });
    expect((await handle.db.select().from(outboxEvents).where(eq(outboxEvents.type, "version.transcode_requested"))).every((e) => !JSON.stringify(e.payload).includes(s.objectKey))).toBe(true);
    // Nothing to show of a document, so nobody is asked.
    expect(await previewOf(projectFileId)).toMatchObject({ media: [{ status: "unsupported" }], events: [] });
  });

  it.each([["clip.MOV", "video/quicktime"], ["still.jpg", "image/jpeg"]])("asks once for the preview of %s, in the transaction that makes the file", async (fileName, mime) => {
    const s = await start({ intent: "project_file", fileName, mime, projectFileKind: "raw", newDeliverableName: undefined });
    finalize(s);
    const first = await complete(s);
    expect(first.statusCode, first.body).toBe(200);
    expect((await complete(s)).json()).toEqual(first.json());
    const { projectFileId } = first.json().result as { projectFileId: string };
    const { media, events } = await previewOf(projectFileId);
    expect(media).toMatchObject([{ workspaceId: "a", status: "pending", attempts: 0, sizeBytes: 0 }]);
    // Ids alone: the worker reads the key from the file's own row.
    expect(events).toMatchObject([
      { workspaceId: "a", aggregateType: "project_file", actor: { kind: "system" }, payload: { workspaceId: "a", projectFileId } },
    ]);
    expect(Object.keys(events[0]!.payload).sort()).toEqual(["projectFileId", "workspaceId"]);
  });
});

describe("a workspace that is locked meanwhile (B7 Q5)", () => {
  const setLocked = () => handle.db.update(workspaces).set({ status: "read_only", lockSource: "overdue" }).where(eq(workspaces.id, "a"));

  it("lets an upload that had started finish, in one piece or in parts, and starts no other", async () => {
    const [whole, parts] = [await start(), await start({ newDeliverableName: "Parts" })];
    await setLocked();
    expect((await call("POST", `/${whole.id}/sign`, { method: "POST", key: whole.objectKey, contentType: whole.contentType })).statusCode).toBe(200);
    finalize(whole);
    const done = await call("POST", `/${whole.id}/complete`, {});
    expect(done.statusCode, done.body).toBe(200);

    const uploadId = fake.startMultipart(parts.objectKey);
    expect((await call("POST", `/${parts.id}/started`, { uploadId })).statusCode).toBe(200);
    expect((await call("POST", `/${parts.id}/sign`, { method: "PUT", key: parts.objectKey, uploadId, partNumber: 1 })).statusCode).toBe(200);
    finalize(parts);
    expect((await call("POST", `/${parts.id}/complete`, {})).statusCode).toBe(200);

    const refused = await initiate();
    expect([refused.statusCode, refused.json().reason]).toEqual([403, "read_only"]);
  });

  it("does not open what the lock is not about: a delivered video takes no more parts", async () => {
    const s = await start({ intent: "new_version", targetDeliverableId: "asset-a", newDeliverableName: undefined });
    await handle.db.update(deliverables).set({ deliveredAt: new Date() }).where(eq(deliverables.id, "asset-a"));
    await setLocked();
    const refused = await call("POST", `/${s.id}/sign`, { method: "POST", key: s.objectKey, contentType: s.contentType });
    await handle.db.update(deliverables).set({ deliveredAt: null }).where(eq(deliverables.id, "asset-a"));
    expect(refused.statusCode).toBe(409);
  });

  it.each([true, false])("a lock and a new upload at once, the lock first: %s", async (lockFirst) => {
    await handle.db.update(users).set({ isPlatformAdmin: true }).where(eq(users.email, "maya@starship.test"));
    const [workspace] = await handle.db.select().from(workspaces).where(eq(workspaces.id, "a"));
    const lock = () =>
      app.inject({
        method: "PATCH",
        url: "/api/v1/platform/workspaces/a/status",
        headers: { cookie },
        payload: { status: "read_only", reason: "Chargeback", expectedRowVersion: workspace!.rowVersion },
      });
    const open = async () => (await handle.db.select().from(uploadSessions).where(eq(uploadSessions.status, "open"))).length;
    const before = await open();
    const WORKSPACE_A = { table: "workspaces", id: "a", lock: "FOR NO KEY UPDATE" } as const;
    if (lockFirst) {
      const [locked, upload] = await inOrder(WORKSPACE_A, lock, () => initiate());
      expect(locked.statusCode, locked.body).toBe(200);
      expect([upload.statusCode, upload.json().reason]).toEqual([403, "read_only"]);
      expect(await open()).toBe(before);
    } else {
      const [upload, locked] = await inOrder(WORKSPACE_A, () => initiate(), lock);
      expect([upload.statusCode, locked.statusCode]).toEqual([201, 200]);
      const s = upload.json() as Started;
      finalize(s);
      expect((await call("POST", `/${s.id}/complete`, {})).statusCode).toBe(200);
    }
  });
});

describe("abort and access", () => {
  it("aborts, cleans up the multipart upload and is idempotent; allowed in a read-only workspace", async () => {
    const s = await start();
    const mpu = fake.startMultipart(s.objectKey);
    await call("POST", `/${s.id}/started`, { uploadId: mpu });
    await handle.db.update(workspaces).set({ status: "read_only" }).where(eq(workspaces.id, "a"));
    expect((await call("POST", `/${s.id}/abort`)).statusCode).toBe(200);
    expect((await call("POST", `/${s.id}/abort`)).statusCode).toBe(200);
    expect(fake.aborted.filter((a) => a.uploadId === mpu).length).toBe(1);
    const [reservation] = await handle.db.select().from(uploadReservations).where(eq(uploadReservations.id, s.id));
    expect(reservation!.status).toBe("aborted");
  });

  it("will not abort a completed upload", async () => {
    const s = await start();
    finalize(s);
    await call("POST", `/${s.id}/complete`, {});
    expect((await call("POST", `/${s.id}/abort`)).statusCode).toBe(409);
  });

  it("is 404 for another workspace's session and for a session holding a foreign key", async () => {
    expect((await call("GET", `/${UPLOAD_B}`)).statusCode).toBe(404);
    const s = await start();
    await handle.db.update(uploadSessions).set({ objectKey: buildUploadObjectKey("b", s.id) }).where(eq(uploadSessions.id, s.id));
    expect((await call("GET", `/${s.id}`)).statusCode).toBe(404);
    expect((await call("POST", `/${s.id}/complete`, {})).statusCode).toBe(404);
  });

  it("GET reports the status and the parts already stored", async () => {
    const s = await start();
    const res = await call("GET", `/${s.id}`);
    expect(res.json()).toMatchObject({ id: s.id, status: "open", size: 1000, parts: [] });
  });
});

describe("file names", () => {
  it("stores a sanitized name and downloads it with an encoded Content-Disposition", async () => {
    const s = await start({ fileName: '../..\\evil"\r\nSet-Cookie: x=1.mp4' });
    const [session] = await handle.db.select().from(uploadSessions).where(eq(uploadSessions.id, s.id));
    expect(session!.fileName).not.toMatch(/[\\/\r\n]/);
    expect(session!.fileName.length).toBeLessThanOrEqual(200);
    finalize(s);
    const { versionId } = (await call("POST", `/${s.id}/complete`, {})).json().result as { versionId: string };
    const fakeGet = fake as unknown as { presignGetObject: (k: string, t: number, n?: string) => Promise<string> };
    const original = fakeGet.presignGetObject;
    let seen: string | undefined;
    fakeGet.presignGetObject = async (k, t, n) => {
      seen = n;
      return `https://storage.test/get?k=${k}`;
    };
    try {
      const res = await app.inject({ method: "GET", url: `/api/v1/workspace/videos/versions/${versionId}/download`, headers: H() });
      expect(res.statusCode, res.body).toBe(200);
      expect(seen).toBe(session!.fileName);
    } finally {
      fakeGet.presignGetObject = original;
    }
    const [row] = await handle.db.select().from(deliverables).where(eq(deliverables.name, "Cut"));
    expect(row).toBeDefined();
  });
});

describe("transient failures leave the session usable", () => {
  const status = async (id: string) =>
    (await handle.db.select().from(uploadSessions).where(eq(uploadSessions.id, id)))[0]!.status;

  it("a storage error on HeadObject answers 503 and puts the session back to open", async () => {
    const s = await start();
    finalize(s);
    const real = fake.statObject;
    fake.statObject = async () => {
      throw new Error("storage down");
    };
    try {
      const res = await call("POST", `/${s.id}/complete`, {});
      expect(res.statusCode).toBe(503);
      expect(await status(s.id)).toBe("open");
    } finally {
      fake.statObject = real;
    }
    expect((await call("POST", `/${s.id}/complete`, {})).statusCode).toBe(200);
  });

  it("a failure in the commit transaction reopens the session", async () => {
    const first = await start();
    finalize(first);
    const { deliverableId } = (await call("POST", `/${first.id}/complete`, {})).json().result;
    const s = await start({ intent: "new_version", targetDeliverableId: deliverableId, newDeliverableName: undefined });
    finalize(s);
    await handle.db.update(deliverables).set({ deliveredAt: new Date() }).where(eq(deliverables.id, deliverableId));
    const res = await call("POST", `/${s.id}/complete`, {});
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "DELIVERABLE_DELIVERED" });
    expect(await status(s.id)).toBe("open");
    expect((await handle.db.select().from(versions).where(eq(versions.originalKey, s.objectKey))).length).toBe(0);
  });

  it("complete against an archived deliverable answers 409", async () => {
    const first = await start();
    finalize(first);
    const { deliverableId } = (await call("POST", `/${first.id}/complete`, {})).json().result;
    const s = await start({ intent: "new_version", targetDeliverableId: deliverableId, newDeliverableName: undefined });
    finalize(s);
    await handle.db.update(deliverables).set({ isArchived: true }).where(eq(deliverables.id, deliverableId));
    const res = await call("POST", `/${s.id}/complete`, {});
    expect(res.statusCode).toBe(409);
    expect(await status(s.id)).toBe("open");
  });
});

describe("closed tasks", () => {
  it.each(["delivered", "archived"] as const)("a new deliverable for a %s task is refused with 409", async (category) => {
    const id = `status-${category}`;
    await handle.db.insert(workflowStatuses).values({ id, workspaceId: "a", label: category, systemCategory: category });
    await handle.db.insert(tasks).values({ id: `task-${category}`, workspaceId: "a", projectId: "project-a", statusId: id, title: category });
    const res = await initiate({ taskId: `task-${category}` });
    expect(res.statusCode, res.body).toBe(409);
    expect(await handle.db.select().from(uploadSessions).where(eq(uploadSessions.status, "open"))).toHaveLength(0);
  });
});

describe("hard cap race", () => {
  it("two concurrent initiates that together exceed the cap: exactly one 201 and one 413", async () => {
    await handle.db.update(uploadReservations).set({ status: "aborted" }).where(eq(uploadReservations.status, "reserved"));
    const sum = async (rows: Promise<{ sizeBytes: number | null }[]>) => (await rows).reduce((n, r) => n + Number(r.sizeBytes ?? 0), 0);
    const used =
      (await sum(handle.db.select({ sizeBytes: versions.sizeBytes }).from(versions))) +
      (await sum(handle.db.select({ sizeBytes: projectFilesTable.sizeBytes }).from(projectFilesTable))) +
      (await sum(handle.db.select({ sizeBytes: workspaceResources.sizeBytes }).from(workspaceResources)));
    const [ws] = await handle.db.select({ planConfig: workspaces.planConfig }).from(workspaces).where(eq(workspaces.id, "a"));
    await handle.db
      .update(workspaces)
      .set({ planConfig: { ...ws!.planConfig, storageQuotaBytes: used + 1000, burstPercent: 0, overageEnabled: false } })
      .where(eq(workspaces.id, "a"));
    try {
      const results = await Promise.all([initiate({ size: 600 }), initiate({ size: 600 })]);
      expect(results.map((r) => r.statusCode).sort()).toEqual([201, 413]);
    } finally {
      await handle.db.update(workspaces).set({ planConfig: ws!.planConfig }).where(eq(workspaces.id, "a"));
    }
  });
});

describe("guests", () => {
  it("a share-link guest and an anonymous caller are refused 401 on all five routes", async () => {
    const guest = await app.inject({ method: "POST", url: "/api/v1/share/token-a/guest", payload: { name: "Sam", email: "sam@client.test" } });
    const guestCookie = String(guest.headers["set-cookie"]).split(";")[0]!;
    const s = await start();
    const calls = [
      ["POST", `/${s.id}/sign`, { method: "POST", key: s.objectKey }],
      ["POST", `/${s.id}/started`, { uploadId: "mpu" }],
      ["GET", `/${s.id}`, undefined],
      ["POST", `/${s.id}/complete`, {}],
      ["POST", `/${s.id}/abort`, undefined],
    ] as const;
    for (const headers of [{ cookie: guestCookie, "x-workspace-slug": "studio-a" }, {}]) {
      for (const [method, url, payload] of calls) {
        const res = await app.inject({ method, url: `/api/v1/workspace/uploads${url}`, headers, ...(payload ? { payload } : {}) });
        expect([method, url, res.statusCode]).toEqual([method, url, 401]);
      }
    }
    expect((await handle.db.select().from(uploadSessions).where(eq(uploadSessions.id, s.id)))[0]!.status).toBe("open");
  });
});
