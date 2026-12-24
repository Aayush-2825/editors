/**
 * Upload sessions (ARCHITECTURE §8 F2). Nothing but a session and its
 * reservation exists until `complete`, which creates the deliverable (for a new
 * one), the version, its number and the transcode request in one transaction.
 *
 * Lock order (§6.6): workspaces (NO KEY UPDATE, initiate only) → projects →
 * raw_folders → deliverables → upload_sessions → versions → tasks. Storage is never called
 * while a lock is held.
 */
import { actorUserId, deny, authorize, type PolicyContext, type ResourceRef } from "@repo/authz";
import { appendEvent, enqueueTranscodeIn, eventActorOf, lockTask, moveTaskAsSystem, requestPreviewIn } from "@repo/commands";
import {
  and,
  auditLogs,
  count,
  deliverables,
  eq,
  generateId,
  gt,
  inArray,
  isNull,
  maxOr,
  projectFiles,
  projects,
  rawFolders,
  sumOrZero,
  tasks,
  uploadReservations,
  uploadSessions,
  versions,
  workspaces,
  type ScopedRepository,
} from "@repo/db";
import {
  canonicalContentType,
  isWorkspaceWritable,
  MAX_OPEN_UPLOADS_PER_USER,
  sanitizeFileName,
  storageHardStopBytes,
  UPLOAD_COMPLETING_STALE_MS,
  UPLOAD_SESSION_TTL_MS,
  uploadPartSizeBytes,
  uploadTotalParts,
  type CreateUploadInput,
  type DuplicateSuggestion,
  type SignUploadRequest,
  type UploadResult,
} from "@repo/shared";
import {
  buildDerivedPrefix,
  buildUploadObjectKey,
  cleanupSessionStorage,
  isSessionObjectKey,
  type StorageClient,
} from "@repo/storage";
import { ApiHttpError } from "../lib/errors.js";
import { AuthzDeniedError, assertAllowed, type RequestAuthz } from "../middleware/authz.js";
import { moveProcessing } from "./versions.js";
import { payableEditorFor } from "./deliverables.js";
import { orderKeyAtEnd } from "../lib/order-keys.js";
import { ensureWorkspaceWorkflowStatuses } from "../services/workflow-service.js";
import { DUPLICATE_NAME_RATIO, nameSimilarity } from "../lib/duplicate-match.js";
import type { AuditSource } from "./support.js";

type Session = typeof uploadSessions.$inferSelect;

export const UPLOAD_NOT_FOUND = () => new ApiHttpError(404, "UPLOAD_NOT_FOUND", "Upload not found.");
const notOpen = () => new ApiHttpError(403, "UPLOAD_NOT_OPEN", "This upload is no longer open.");
const expired = () => new ApiHttpError(403, "UPLOAD_EXPIRED", "This upload has expired.");
const gone = () => new ApiHttpError(410, "UPLOAD_EXPIRED", "This upload has expired.");

const isMissingUpload = (err: unknown) => (err as { name?: string })?.name === "NoSuchUpload";

/** The commit-time check; both answers are 409 (the deliverable moved on after the session began). */
function stateDenial(deliverable: typeof deliverables.$inferSelect): ApiHttpError | AuthzDeniedError | null {
  if (deliverable.deliveredAt) return new AuthzDeniedError(deny("state", "DELIVERABLE_DELIVERED"));
  if (deliverable.isArchived) {
    return new ApiHttpError(409, "DELIVERABLE_ARCHIVED", "This video asset is archived.");
  }
  return null;
}

// ---------------------------------------------------------------- initiate

export interface InitiateContext {
  authz: RequestAuthz;
  userId: string;
  body: CreateUploadInput;
  audit: AuditSource;
}

export interface UploadPlan {
  readonly authz: RequestAuthz;
  readonly userId: string;
  readonly body: CreateUploadInput;
  readonly fileName: string;
  readonly contentType: string;
  readonly targetDeliverableId: string | null;
  readonly taskId: string | null;
  readonly rawFolderId: string | null;
  readonly isClientVisible: boolean;
  readonly duplicateSuggestion: DuplicateSuggestion | null;
}

/**
 * The deliverable a new upload probably duplicates: the same file first, else a
 * similar name. Candidates are only those the caller may view and upload to, so
 * the answer never names anything they could not already see.
 */
async function findDuplicate(
  authz: RequestAuthz,
  body: Extract<CreateUploadInput, { intent: "new_deliverable" }>,
): Promise<DuplicateSuggestion | null> {
  const rows = await authz.repo
    .select({
      id: deliverables.id,
      name: deliverables.name,
      versionNumber: versions.versionNumber,
      hash: versions.contentSha256Partial,
      versionDeletedAt: versions.deletedAt,
      processingStatus: versions.processingStatus,
    })
    .from(deliverables)
    .leftJoin(versions, eq(versions.deliverableId, deliverables.id))
    .where(
      and(
        eq(deliverables.projectId, body.projectId),
        isNull(deliverables.deletedAt),
        eq(deliverables.isArchived, false),
        isNull(deliverables.deliveredAt),
      ),
    );
  const policy = await authz.load({ projectIds: [body.projectId], deliverableIds: rows.map((row) => row.id) });
  const allowed = (id: string) =>
    (["view", "upload"] as const).every((action) => authorize(policy, { kind: "deliverable", id }, action).allow);

  const hash = body.partialHash?.toLowerCase();
  const candidates = new Map<string, { name: string; last: number; same: number | null }>();
  for (const row of rows) {
    const found = candidates.get(row.id) ?? { name: row.name, last: 0, same: null };
    candidates.set(row.id, found);
    // Deleted and trashed versions keep their numbers (the next one skips them), but match nothing.
    found.last = Math.max(found.last, row.versionNumber ?? 0);
    const live = row.versionDeletedAt === null && row.processingStatus !== "trashed";
    if (hash && live && row.hash?.toLowerCase() === hash) {
      found.same = Math.max(found.same ?? 0, row.versionNumber!);
    }
  }

  const ranked = [...candidates]
    .filter(([id]) => allowed(id))
    .map(([id, c]) => ({ id, ...c, ratio: nameSimilarity(body.newDeliverableName, c.name) }))
    .filter((c) => c.same !== null || c.ratio >= DUPLICATE_NAME_RATIO)
    .sort((a, b) => Number(b.same !== null) - Number(a.same !== null) || b.ratio - a.ratio);
  const best = ranked[0];
  if (!best) return null;
  return {
    deliverableId: best.id,
    name: best.name,
    nextVersionNumber: best.last + 1,
    match: best.same !== null ? "content" : "name",
    matchedVersionNumber: best.same,
  };
}

/**
 * Validates and authorizes (before any idempotency claim, so a caller who may not
 * upload is refused whatever header they send, and a replay is authorized again).
 */
export async function prepareUpload(ctx: InitiateContext): Promise<UploadPlan> {
  const { authz, userId, body } = ctx;

  const fileName = sanitizeFileName(body.fileName);
  const contentType = canonicalContentType(body.intent, fileName, body.mime);
  if (!contentType) {
    throw new ApiHttpError(422, "UNSUPPORTED_MEDIA_TYPE", "This file type cannot be uploaded as a video.");
  }

  const targetDeliverableId = body.intent === "new_version" ? body.targetDeliverableId : null;
  const taskId = body.intent === "new_version" ? null : (body.taskId ?? null);
  const rawFolderId = body.intent === "project_file" ? (body.rawFolderId ?? null) : null;
  const ref: ResourceRef = targetDeliverableId
    ? { kind: "deliverable", id: targetDeliverableId }
    : { kind: "project", id: body.projectId };
  const policy = await authz.load({
    projectIds: [body.projectId],
    rawFolderIds: rawFolderId ? [rawFolderId] : [],
    deliverableIds: targetDeliverableId ? [targetDeliverableId] : [],
    taskIds: taskId ? [taskId] : [],
  });
  authz.assert(policy, ref, "upload");
  if (rawFolderId) {
    authz.assert(policy, { kind: "raw_folder", id: rawFolderId }, "upload");
    if (policy.rawFolders.get(rawFolderId)!.projectId !== body.projectId) throw new AuthzDeniedError(deny("not_found"));
  }
  if (targetDeliverableId && policy.deliverables.get(targetDeliverableId)?.projectId !== body.projectId) {
    throw new ApiHttpError(404, "ASSET_NOT_FOUND", "Target video asset not found.");
  }
  if (taskId && policy.tasks.get(taskId)?.projectId !== body.projectId) {
    throw new ApiHttpError(404, "TASK_NOT_FOUND", "Task not found.");
  }
  const taskCategory = taskId ? policy.tasks.get(taskId)?.category : undefined;
  if (taskCategory === "delivered" || taskCategory === "archived") {
    throw new ApiHttpError(409, "TASK_CLOSED", "This task is delivered or archived; reopen it before adding a video.");
  }
  // Sharing at upload time is a visibility change (§5.5 #2), so asking for it needs that right.
  const isClientVisible = body.intent !== "project_file" && body.isClientVisible;
  if (isClientVisible) authz.assert(policy, ref, "upload_client_visible");

  const duplicateSuggestion = body.intent === "new_deliverable" ? await findDuplicate(authz, body) : null;

  return { authz, userId, body, fileName, contentType, targetDeliverableId, taskId, rawFolderId, isClientVisible, duplicateSuggestion };
}

/** Reserves quota and writes the session; returns the response body. Runs inside `idempotently`. */
export async function reserveUpload(
  plan: UploadPlan,
  complete: (tx: ScopedRepository, body: object) => Promise<void>,
) {
  const { authz, userId, body, fileName, contentType, targetDeliverableId, taskId, rawFolderId, isClientVisible } = plan;
  const { repo } = authz;
  const workspaceId = repo.workspaceId;
  const sessionId = generateId();
  const objectKey = buildUploadObjectKey(workspaceId, sessionId);
  const partSizeBytes = uploadPartSizeBytes(body.size);
  const expiresAt = new Date(Date.now() + UPLOAD_SESSION_TTL_MS);

  return repo.transaction(async (tx) => {
    // First in the lock order: serialises the quota sum. NO KEY UPDATE, never FOR UPDATE,
    // which would conflict with the key-share lock of every tenant insert.
    const [ws] = await tx
      .select({ planConfig: workspaces.planConfig, status: workspaces.status })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .limit(1)
      .for("no key update");
    if (!ws) throw new ApiHttpError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
    // Locked since `authorize` said yes.
    if (!isWorkspaceWritable(ws.status)) assertAllowed(deny("read_only"));

    if (targetDeliverableId) {
      // Re-check under the lock: a delivery or archive since `authorize` must not slip through.
      const [deliverable] = await tx
        .select()
        .from(deliverables)
        .where(eq(deliverables.id, targetDeliverableId))
        .limit(1)
        .for("share");
      if (!deliverable || deliverable.deletedAt || deliverable.projectId !== body.projectId) {
        throw new ApiHttpError(404, "ASSET_NOT_FOUND", "Target video asset not found.");
      }
      const denial = stateDenial(deliverable);
      if (denial) throw denial;
    }

    const now = new Date();
    const [open] = await tx
      .select({ n: count() })
      .from(uploadSessions)
      .where(
        and(
          eq(uploadSessions.userId, userId),
          inArray(uploadSessions.status, ["open", "completing"]),
          gt(uploadSessions.expiresAt, now),
        ),
      );
    if ((open?.n ?? 0) >= MAX_OPEN_UPLOADS_PER_USER) {
      throw new ApiHttpError(429, "TOO_MANY_OPEN_UPLOADS", "Finish or cancel an upload before starting another.");
    }

    // The one storage number, plus what open uploads have reserved. Only this gate counts those.
    const [usage, [reserved]] = await Promise.all([
      tx.storageUsage(),
      tx
        .select({ total: sumOrZero(uploadReservations.reservedBytes) })
        .from(uploadReservations)
        .where(and(eq(uploadReservations.status, "reserved"), gt(uploadReservations.expiresAt, now))),
    ]);
    const used = usage.billedBytes + (reserved?.total ?? 0);
    if (!ws.planConfig.overageEnabled && used + body.size > storageHardStopBytes(ws.planConfig)) {
      throw new ApiHttpError(
        413,
        "QUOTA_EXCEEDED",
        "Workspace storage burst limit reached. Free space or enable overage billing.",
      );
    }

    // One id for both rows: the reservation is keyed by its session (§7.1).
    await tx.insert(uploadReservations).values({
      id: sessionId,
      workspaceId,
      deliverableId: null,
      versionId: null,
      uploadId: null,
      objectKey,
      reservedBytes: body.size,
      status: "reserved",
      expiresAt,
      createdById: userId,
    });
    await tx.insert(uploadSessions).values({
      id: sessionId,
      workspaceId,
      userId,
      intent: body.intent,
      targetDeliverableId,
      newDeliverableName: body.intent === "new_deliverable" ? body.newDeliverableName : null,
      projectId: body.projectId,
      objectKey,
      s3UploadId: null,
      sizeBytes: body.size,
      reservationId: sessionId,
      taskId,
      folderName: body.intent === "new_deliverable" ? (body.folderName ?? null) : null,
      isClientVisible,
      fileName,
      contentType,
      partSizeBytes,
      partialHash: body.partialHash ?? null,
      projectFileKind: body.intent === "project_file" ? body.projectFileKind : null,
      rawFolderId,
      expiresAt,
    });

    const response = {
      id: sessionId,
      intent: body.intent,
      objectKey,
      contentType,
      partSizeBytes,
      totalParts: uploadTotalParts(body.size),
      expiresAt: expiresAt.toISOString(),
      duplicateSuggestion: plan.duplicateSuggestion,
    };
    await complete(tx, response);
    return response;
  });
}

// ------------------------------------------------------------ session access

async function loadSession(authz: RequestAuthz, id: string): Promise<Session> {
  const [session] = await authz.repo.select().from(uploadSessions).where(eq(uploadSessions.id, id)).limit(1);
  if (!session) throw UPLOAD_NOT_FOUND();
  // A row holding any other key is a bug or tampering: never act on it.
  if (!isSessionObjectKey(session.objectKey, authz.repo.workspaceId, session.id)) throw UPLOAD_NOT_FOUND();
  return session;
}

/**
 * Who may continue a session. The starter needs `upload`; someone else needs
 * `manage_upload` on its deliverable (project-level sessions are the starter's alone).
 *
 * A read-only lock does not count here: no session starts in a locked workspace, so this one
 * is from before, and may finish (B7 Q5). `anyState` tolerates what a delivery or an archive
 * denies since the start: abort, reading it, and complete, whose commit re-checks the
 * deliverable and answers 409.
 */
type AccessMode = "strict" | "anyState";

async function sessionAccess(authz: RequestAuthz, session: Session, mode: AccessMode = "strict") {
  const own = session.userId === actorUserId(authz.actor);
  const deliverableId = session.targetDeliverableId;
  const loaded = await authz.load({
    projectIds: [session.projectId],
    deliverableIds: deliverableId ? [deliverableId] : [],
  });
  const policy: PolicyContext =
    loaded.workspace.status === "read_only" ? { ...loaded, workspace: { ...loaded.workspace, status: "active" } } : loaded;
  if (!own) {
    if (!deliverableId) throw UPLOAD_NOT_FOUND();
    authz.assert(policy, { kind: "deliverable", id: deliverableId }, "manage_upload");
  }
  const ref: ResourceRef = deliverableId
    ? { kind: "deliverable", id: deliverableId }
    : { kind: "project", id: session.projectId };
  const decision = authorize(policy, ref, "upload");
  if (decision.allow || (mode === "anyState" && decision.reason === "state")) return;
  assertAllowed(decision);
}

// -------------------------------------------------------------------- sign

export async function signUpload(
  authz: RequestAuthz,
  storage: StorageClient,
  id: string,
  req: SignUploadRequest,
  ttlSeconds: number,
) {
  const session = await loadSession(authz, id);
  await sessionAccess(authz, session);
  if (session.status !== "open") throw notOpen();
  if (session.expiresAt.getTime() <= Date.now()) throw expired();

  const notAllowed = (code: string, message: string) => new ApiHttpError(403, code, message);
  if (req.key !== session.objectKey) {
    throw notAllowed("UPLOAD_KEY_NOT_ALLOWED", "This upload may only sign its own object.");
  }
  const denyOp = () => notAllowed("UPLOAD_OPERATION_NOT_ALLOWED", "This operation is not allowed for an upload.");

  if (req.uploadId === undefined) {
    // CreateMultipartUpload is the only operation without an upload id, and only once.
    if (req.method !== "POST" || req.partNumber !== undefined) throw denyOp();
    if (session.s3UploadId) throw denyOp();
  } else {
    if (!session.s3UploadId || req.uploadId !== session.s3UploadId) {
      throw notAllowed("UPLOAD_ID_MISMATCH", "That multipart upload does not belong to this session.");
    }
    if (req.partNumber !== undefined) {
      if (req.method !== "PUT") throw denyOp();
      if (req.partNumber > uploadTotalParts(session.sizeBytes)) {
        throw notAllowed("PART_OUT_OF_RANGE", "That part is beyond the reserved size.");
      }
    }
  }

  const signed = await storage.presignMultipartRequest({
    method: req.method,
    key: session.objectKey,
    ...(req.uploadId !== undefined ? { uploadId: req.uploadId } : {}),
    ...(req.partNumber !== undefined ? { partNumber: req.partNumber } : {}),
    contentType: session.contentType,
    expiresInSeconds: ttlSeconds,
  });
  if (!signed) throw denyOp();
  return signed;
}

// ----------------------------------------------------------------- started

export async function markUploadStarted(authz: RequestAuthz, storage: StorageClient, id: string, uploadId: string) {
  const session = await loadSession(authz, id);
  await sessionAccess(authz, session);
  if (session.status !== "open") throw notOpen();
  if (session.expiresAt.getTime() <= Date.now()) throw expired();
  if (session.s3UploadId === uploadId) return { id, uploadId };
  if (session.s3UploadId) {
    throw new ApiHttpError(409, "UPLOAD_ALREADY_STARTED", "This upload already has a multipart upload.");
  }
  try {
    await storage.listParts(session.objectKey, uploadId);
  } catch (err) {
    if (isMissingUpload(err)) {
      throw new ApiHttpError(422, "UPLOAD_ID_INVALID", "That multipart upload does not exist for this session.");
    }
    throw new ApiHttpError(503, "STORAGE_UNAVAILABLE", "Object storage is unreachable.");
  }
  const updated = await authz.repo
    .update(uploadSessions)
    .set({ s3UploadId: uploadId, updatedAt: new Date() })
    .where(and(eq(uploadSessions.id, id), isNull(uploadSessions.s3UploadId), eq(uploadSessions.status, "open")))
    .returning({ id: uploadSessions.id });
  if (updated.length === 0) {
    const again = await loadSession(authz, id);
    if (again.s3UploadId !== uploadId) {
      throw new ApiHttpError(409, "UPLOAD_ALREADY_STARTED", "This upload already has a multipart upload.");
    }
  }
  return { id, uploadId };
}

// --------------------------------------------------------------------- get

async function resultOf(repo: ScopedRepository, session: Session): Promise<(UploadResult & { actualBytes: number }) | null> {
  if (session.status !== "completed") return null;
  const [reservation] = await repo
    .select({ actualBytes: uploadReservations.actualBytes })
    .from(uploadReservations)
    .where(eq(uploadReservations.id, session.reservationId))
    .limit(1);
  const actualBytes = reservation?.actualBytes ?? session.sizeBytes;
  if (session.resultVersionId) {
    const [version] = await repo
      .select({ id: versions.id, deliverableId: versions.deliverableId, versionNumber: versions.versionNumber })
      .from(versions)
      .where(eq(versions.id, session.resultVersionId))
      .limit(1);
    if (version) {
      return { kind: "version", versionId: version.id, deliverableId: version.deliverableId, versionNumber: version.versionNumber, actualBytes };
    }
  }
  if (session.resultProjectFileId) {
    return {
      kind: "project_file",
      projectFileId: session.resultProjectFileId,
      ...(session.rawFolderId ? { relocated: true } : {}),
      actualBytes,
    };
  }
  return null;
}

export async function getUpload(authz: RequestAuthz, storage: StorageClient | undefined, id: string) {
  const session = await loadSession(authz, id);
  await sessionAccess(authz, session, "anyState");
  let parts: Array<{ partNumber: number; sizeBytes: number; eTag: string }> = [];
  if (storage && session.status === "open" && session.s3UploadId) {
    try {
      parts = await storage.listParts(session.objectKey, session.s3UploadId);
    } catch (err) {
      if (!isMissingUpload(err)) throw new ApiHttpError(503, "STORAGE_UNAVAILABLE", "Object storage is unreachable.");
    }
  }
  const expiredNow = session.status === "open" && session.expiresAt.getTime() <= Date.now();
  return {
    id: session.id,
    status: expiredNow ? "expired" : session.status,
    intent: session.intent,
    projectId: session.projectId,
    targetDeliverableId: session.targetDeliverableId,
    fileName: session.fileName,
    contentType: session.contentType,
    size: session.sizeBytes,
    partSizeBytes: session.partSizeBytes,
    totalParts: uploadTotalParts(session.sizeBytes),
    uploadId: session.s3UploadId,
    parts,
    expiresAt: session.expiresAt.toISOString(),
    failureCode: session.failureCode,
    result: await resultOf(authz.repo, session),
  };
}

// ---------------------------------------------------------------- complete

const normalizeType = (type: string | null) => (type ?? "").split(";")[0]!.trim().toLowerCase();

/** Closes a session whose object cannot be accepted, then removes the object. */
async function rejectUpload(authz: RequestAuthz, storage: StorageClient, session: Session, code: string, audit: AuditSource) {
  await authz.repo.transaction(async (tx) => {
    const now = new Date();
    await tx
      .update(uploadSessions)
      .set({ status: "aborted", failureCode: code, updatedAt: now })
      .where(and(eq(uploadSessions.id, session.id), inArray(uploadSessions.status, ["open", "completing"])));
    await tx
      .update(uploadReservations)
      .set({ status: "aborted", updatedAt: now })
      .where(and(eq(uploadReservations.id, session.reservationId), eq(uploadReservations.status, "reserved")));
    await tx.insert(auditLogs).values({
      id: generateId(),
      workspaceId: tx.workspaceId,
      actorUserId: audit.actorUserId,
      ipAddress: audit.ipAddress ?? null,
      userAgent: audit.userAgent ?? null,
      action: "upload.rejected",
      targetType: "upload_session",
      targetId: session.id,
      metadata: { code, declaredBytes: session.sizeBytes },
    });
  });
  await cleanAndMark(authz.repo, storage, session);
}

async function cleanAndMark(repo: ScopedRepository, storage: StorageClient, session: Session) {
  try {
    await cleanupSessionStorage(storage, { ...session, workspaceId: repo.workspaceId });
    await repo
      .update(uploadSessions)
      .set({ storageCleanedAt: new Date() })
      .where(eq(uploadSessions.id, session.id));
  } catch {
    // The janitor retries sessions with no `storage_cleaned_at`.
  }
}

/** Best effort: a transient failure after the claim must not strand the session in `completing`. */
async function reopen(repo: ScopedRepository, id: string) {
  try {
    await repo
      .update(uploadSessions)
      .set({ status: "open", updatedAt: new Date() })
      .where(and(eq(uploadSessions.id, id), eq(uploadSessions.status, "completing")));
  } catch {
    // The 60 s stale reclaim in the claim step is the fallback.
  }
}

export async function completeUpload(
  authz: RequestAuthz,
  storage: StorageClient,
  id: string,
  audit: AuditSource,
): Promise<{ status: "completed"; actualBytes: number; result: UploadResult }> {
  const { repo } = authz;
  let session = await loadSession(authz, id);
  await sessionAccess(authz, session, "anyState");

  // 1. Claim (short transaction).
  const claim = await repo.transaction(async (tx) => {
    const [row] = await tx.select().from(uploadSessions).where(eq(uploadSessions.id, id)).limit(1).for("update");
    if (!row) throw UPLOAD_NOT_FOUND();
    const now = Date.now();
    if (row.status === "completed") return { replay: row };
    if (row.status === "aborted") throw new ApiHttpError(409, "UPLOAD_NOT_OPEN", "This upload was cancelled.");
    if (row.status === "expired" || row.expiresAt.getTime() <= now) throw gone();
    if (row.status === "completing" && now - row.updatedAt.getTime() < UPLOAD_COMPLETING_STALE_MS) {
      throw new ApiHttpError(409, "UPLOAD_COMPLETING", "This upload is being completed.", { "Retry-After": "2" });
    }
    await tx
      .update(uploadSessions)
      .set({ status: "completing", updatedAt: new Date(now) })
      .where(eq(uploadSessions.id, id));
    return { replay: null, row };
  });
  if (claim.replay) {
    const result = await resultOf(repo, claim.replay);
    if (!result) throw UPLOAD_NOT_FOUND();
    const { actualBytes, ...rest } = result;
    return { status: "completed", actualBytes, result: rest };
  }
  session = claim.row!;

  // 2. Verify the finalized object (no transaction, no lock).
  let stat;
  try {
    stat = await storage.statObject(session.objectKey);
  } catch {
    await reopen(repo, id);
    throw new ApiHttpError(503, "STORAGE_UNAVAILABLE", "Object storage is unreachable.");
  }
  if (!stat) {
    await reopen(repo, id);
    throw new ApiHttpError(409, "UPLOAD_NOT_FINALIZED", "The upload has not been finalized in storage yet.");
  }
  if (stat.contentLength !== session.sizeBytes) {
    await rejectUpload(authz, storage, session, "UPLOAD_SIZE_MISMATCH", audit);
    throw new ApiHttpError(422, "UPLOAD_SIZE_MISMATCH", "The uploaded file does not match the declared size.");
  }
  if (normalizeType(stat.contentType) !== normalizeType(session.contentType)) {
    await rejectUpload(authz, storage, session, "UPLOAD_TYPE_MISMATCH", audit);
    throw new ApiHttpError(422, "UPLOAD_TYPE_MISMATCH", "The uploaded file does not match the declared type.");
  }
  const actualBytes = stat.contentLength;

  // A new video without a planned one gets a task in the first status (P3-A2).
  const firstStatusId =
    session.intent === "new_deliverable" && !session.taskId ? (await ensureWorkspaceWorkflowStatuses(repo))[0]!.id : null;

  // 3. Commit: project → raw folder, or deliverable → session → versions → task.
  let result: UploadResult | { replayOf: Session };
  try {
    result = await commitUpload();
  } catch (err) {
    await reopen(repo, id);
    throw err;
  }

  async function commitUpload(): Promise<UploadResult | { replayOf: Session }> {
    return repo.transaction(async (tx): Promise<UploadResult | { replayOf: Session }> => {
    let deliverable: typeof deliverables.$inferSelect | undefined;
    /** The folder it is meant for, if that is still there. */
    let folder: { id: string } | undefined;
    // Every intent: the project is held before anything below it (MASTER §5), so a delete of it
    // is over before this reads it, or waits for this commit.
    const [project] = await tx
      .select({ deletedAt: projects.deletedAt })
      .from(projects)
      .where(eq(projects.id, session.projectId))
      .limit(1)
      .for("share");
    if (!project || project.deletedAt !== null) throw new ApiHttpError(404, "PROJECT_NOT_FOUND", "Project not found.");
    if (session.intent === "new_version") {
      [deliverable] = await tx
        .select()
        .from(deliverables)
        .where(eq(deliverables.id, session.targetDeliverableId!))
        .limit(1)
        .for("update");
      if (!deliverable || deliverable.deletedAt || deliverable.projectId !== session.projectId) {
        throw new ApiHttpError(404, "ASSET_NOT_FOUND", "Target video asset not found.");
      }
      const denial = stateDenial(deliverable);
      if (denial) throw denial;
    } else if (session.rawFolderId) {
      // No folder is deleted while the project is held, so this answer lasts until the commit.
      [folder] = await tx
        .select({ id: rawFolders.id })
        .from(rawFolders)
        .where(and(eq(rawFolders.id, session.rawFolderId), eq(rawFolders.projectId, session.projectId), isNull(rawFolders.deletedAt)))
        .limit(1)
        .for("key share");
    }

    const [locked] = await tx.select().from(uploadSessions).where(eq(uploadSessions.id, id)).limit(1).for("update");
    if (!locked) throw UPLOAD_NOT_FOUND();
    if (locked.status === "completed") return { replayOf: locked };
    if (locked.status !== "completing") throw notOpen();

    const now = new Date();
    const touched = { updatedAt: now };
    let outcome: UploadResult;

    if (session.intent === "project_file") {
      if (session.taskId) {
        const [task] = await tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.id, session.taskId)).limit(1);
        if (!task) throw new ApiHttpError(404, "TASK_NOT_FOUND", "Task not found.");
      }
      const fileId = generateId();
      const relocated = session.rawFolderId !== null && !folder;
      const [file] = await tx.insert(projectFiles).values({
        id: fileId,
        workspaceId: repo.workspaceId,
        projectId: session.projectId,
        taskId: session.taskId,
        rawFolderId: folder?.id ?? null,
        name: session.fileName,
        kind: session.projectFileKind ?? "other",
        mimeType: session.contentType,
        sizeBytes: actualBytes,
        objectKey: session.objectKey,
        uploadedBy: session.userId,
      }).returning();
      await requestPreviewIn(tx, file!);
      outcome = { kind: "project_file", projectFileId: fileId, ...(relocated ? { relocated } : {}) };
      // What stays in `raw_folder_id` is a folder the file missed: a replay says `relocated` by it.
      await tx
        .update(uploadSessions)
        .set({ status: "completed", resultProjectFileId: fileId, ...(folder ? { rawFolderId: null } : {}), ...touched })
        .where(eq(uploadSessions.id, id));
      await tx.insert(auditLogs).values({
        id: generateId(),
        workspaceId: repo.workspaceId,
        actorUserId: audit.actorUserId,
        ipAddress: audit.ipAddress ?? null,
        userAgent: audit.userAgent ?? null,
        action: "project_file.uploaded",
        targetType: "project_file",
        targetId: fileId,
        metadata: {
          projectId: session.projectId,
          actualBytes,
          uploadSessionId: id,
          ...(session.rawFolderId ? { folderId: folder?.id ?? null } : {}),
          ...(relocated ? { relocatedFrom: session.rawFolderId } : {}),
        },
      });
    } else {
      let deliverableId: string;
      let taskId: string | null;
      if (deliverable) {
        deliverableId = deliverable.id;
        taskId = deliverable.taskId;
      } else {
        deliverableId = generateId();
        taskId = session.taskId;
        let assigneeId: string | null = null;
        if (taskId) {
          const [task] = await tx.select({ assigneeId: tasks.assigneeId }).from(tasks).where(eq(tasks.id, taskId)).limit(1);
          if (!task) throw new ApiHttpError(404, "TASK_NOT_FOUND", "Task not found.");
          assigneeId = task.assigneeId;
        }
        if (!taskId) taskId = await taskForNewVideo(tx, session, firstStatusId!, audit);
        await tx.insert(deliverables).values({
          id: deliverableId,
          workspaceId: repo.workspaceId,
          projectId: session.projectId,
          taskId,
          name: session.newDeliverableName ?? session.fileName,
          folderName: session.folderName,
          createdById: session.userId,
          payableEditorId: await payableEditorFor(tx, { assigneeId, uploaderId: session.userId }),
        });
      }

      // Under the deliverable lock; soft-deleted versions keep their numbers.
      const [max] = await tx
        .select({ maxV: maxOr(versions.versionNumber, 0) })
        .from(versions)
        .where(eq(versions.deliverableId, deliverableId));
      const versionNumber = (max?.maxV ?? 0) + 1;
      const versionId = generateId();
      const [inserted] = await tx
        .insert(versions)
        .values({
          id: versionId,
          workspaceId: repo.workspaceId,
          deliverableId,
          versionNumber,
          originalKey: session.objectKey,
          originalFileName: session.fileName,
          contentSha256Partial: session.partialHash,
          sizeBytes: actualBytes,
          isClientVisible: session.isClientVisible,
          uploadedBy: session.userId,
        })
        .returning();
      await moveProcessing(tx, inserted!, ["start_processing"], { sizeBytes: actualBytes });

      await tx
        .update(uploadReservations)
        .set({ deliverableId, versionId })
        .where(eq(uploadReservations.id, session.reservationId));
      await tx.update(uploadSessions).set({ status: "completed", resultVersionId: versionId, ...touched }).where(eq(uploadSessions.id, id));

      const task = taskId ? await lockTask(tx, taskId) : null;
      if (deliverable && versionNumber === 1 && deliverable.payableEditorId === null) {
        // The first version ever of a planned video: D6 now, for whoever the locked task
        // is assigned to. Never again after this one, whoever it left the video to.
        await tx.updateVersioned(deliverables, {
          id: deliverableId,
          expectedRowVersion: deliverable.rowVersion,
          set: {
            payableEditorId: await payableEditorFor(tx, { assigneeId: task?.assigneeId ?? null, uploaderId: session.userId }),
            ...touched,
          },
        });
      } else if (deliverable) {
        await tx.update(deliverables).set(touched).where(eq(deliverables.id, deliverableId));
      }

      // F2: an upload starts the task (backlog) or resumes it (changes requested).
      // One it has just made stays in the first status.
      if (taskId && (deliverable || session.taskId)) {
        const command = task?.category === "backlog" ? "start" : task?.category === "changes_requested" ? "resume" : null;
        if (command) await moveTaskAsSystem(tx, taskId, command, undefined, { actorUserId: null, cause: "upload_completed" });
      }

      await enqueueTranscodeIn(tx, {
        workspaceId: repo.workspaceId,
        assetId: deliverableId,
        versionId,
        originalObjectKey: session.objectKey,
        previewPrefix: buildDerivedPrefix(repo.workspaceId, versionId),
      });
      await tx.insert(auditLogs).values({
        id: generateId(),
        workspaceId: repo.workspaceId,
        actorUserId: audit.actorUserId,
        ipAddress: audit.ipAddress ?? null,
        userAgent: audit.userAgent ?? null,
        action: "video.uploaded",
        targetType: "video_version",
        targetId: versionId,
        metadata: { assetId: deliverableId, actualBytes, uploadSessionId: id },
      });
      const [seq] = await tx.select({ eventSeq: versions.eventSeq }).from(versions).where(eq(versions.id, versionId)).limit(1);
      await appendEvent(tx, {
        type: "version.upload_completed",
        aggregate: { id: versionId, seq: seq!.eventSeq },
        actor: eventActorOf(audit),
        payload: {
          versionId,
          deliverableId,
          projectId: session.projectId,
          taskId,
          versionNumber,
          uploadedBy: session.userId,
          newDeliverable: !deliverable,
        },
      });
      outcome = { kind: "version", versionId, deliverableId, versionNumber };
    }

    await tx
      .update(uploadReservations)
      .set({ status: "completed", actualBytes, updatedAt: now })
      .where(eq(uploadReservations.id, session.reservationId));
    return outcome;
    });
  }

  if ("replayOf" in result) {
    const replay = await resultOf(repo, result.replayOf);
    if (!replay) throw UPLOAD_NOT_FOUND();
    const { actualBytes: bytes, ...rest } = replay;
    return { status: "completed", actualBytes: bytes, result: rest };
  }
  return { status: "completed", actualBytes, result };
}

/**
 * The task of a video that nobody planned: its name, nobody assigned. The unique
 * `upload_session_id` lets one upload make one, however often it is completed.
 * Inserted before the deliverable that points at it; a new row cannot be waited
 * for, so this does not go against the lock order (MASTER §5, rule 5).
 */
async function taskForNewVideo(tx: ScopedRepository, session: Session, statusId: string, audit: AuditSource): Promise<string> {
  const taskId = generateId();
  await tx.insert(tasks).values({
    id: taskId,
    workspaceId: tx.workspaceId,
    projectId: session.projectId,
    statusId,
    createdById: session.userId,
    title: session.newDeliverableName ?? session.fileName,
    position: await orderKeyAtEnd(tx, statusId),
    uploadSessionId: session.id,
  });
  await tx.insert(auditLogs).values({
    id: generateId(),
    workspaceId: tx.workspaceId,
    actorUserId: audit.actorUserId,
    ipAddress: audit.ipAddress ?? null,
    userAgent: audit.userAgent ?? null,
    action: "task.created",
    targetType: "task",
    targetId: taskId,
    metadata: { projectId: session.projectId, uploadSessionId: session.id },
  });
  return taskId;
}

// ------------------------------------------------------------------- abort

export async function abortUpload(authz: RequestAuthz, storage: StorageClient | undefined, id: string, audit: AuditSource) {
  const { repo } = authz;
  const session = await loadSession(authz, id);
  await sessionAccess(authz, session, "anyState");
  const aborted = await repo.transaction(async (tx) => {
    const [row] = await tx.select().from(uploadSessions).where(eq(uploadSessions.id, id)).limit(1).for("update");
    if (!row) throw UPLOAD_NOT_FOUND();
    if (row.status === "completed") throw new ApiHttpError(409, "UPLOAD_COMPLETED", "This upload is already complete.");
    if (row.status === "aborted" || row.status === "expired") return false;
    const now = new Date();
    await tx.update(uploadSessions).set({ status: "aborted", updatedAt: now }).where(eq(uploadSessions.id, id));
    await tx
      .update(uploadReservations)
      .set({ status: "aborted", updatedAt: now })
      .where(and(eq(uploadReservations.id, row.reservationId), eq(uploadReservations.status, "reserved")));
    await tx.insert(auditLogs).values({
      id: generateId(),
      workspaceId: tx.workspaceId,
      actorUserId: audit.actorUserId,
      ipAddress: audit.ipAddress ?? null,
      userAgent: audit.userAgent ?? null,
      action: "upload.aborted",
      targetType: "upload_session",
      targetId: id,
      metadata: { projectId: row.projectId },
    });
    return true;
  });
  if (aborted && storage) await cleanAndMark(repo, storage, session);
  return { id, status: "aborted" as const };
}

