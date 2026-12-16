/**
 * The durable request to transcode a version (A7a interim, replaced in A8).
 * It is a row in the current `outbox_events`, written in the same transaction
 * as the version, so a crash after the commit cannot leave a `processing`
 * version nobody will encode. A worker relay drains it into BullMQ with
 * `jobId = versionId`. A8 changes the body of this helper (a §7.2 event) and
 * deletes the relay; the call site stays.
 */
import { generateId, outboxEvents, type ScopedRepository } from "@repo/db";

export const TRANSCODE_REQUESTED_EVENT = "version.transcode_requested" as const;

export interface TranscodeRequestPayload {
  workspaceId: string;
  assetId: string;
  versionId: string;
  originalObjectKey: string;
  previewPrefix: string;
}

export async function enqueueTranscodeIn(tx: ScopedRepository, payload: TranscodeRequestPayload): Promise<void> {
  await tx
    .insert(outboxEvents)
    .values({
      id: generateId(),
      workspaceId: payload.workspaceId,
      eventType: TRANSCODE_REQUESTED_EVENT,
      idempotencyKey: `transcode:${payload.versionId}`,
      payload: { ...payload },
    })
    .onConflictDoNothing();
}
