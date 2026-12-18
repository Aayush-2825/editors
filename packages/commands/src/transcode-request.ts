/**
 * The durable request to transcode a version: a `version.transcode_requested`
 * outbox event written in the same transaction as the version, so a crash
 * after the commit cannot leave a `processing` version nobody will encode. The
 * relay sends it to the transcode queue with `jobId = versionId`.
 */
import { eq, versions, type ScopedRepository } from "@repo/db";
import type { EventPayload } from "@repo/events";
import { SYSTEM_SOURCE } from "./audit.js";
import { ReviewNotFoundError } from "./errors.js";
import { appendEvent, eventActorOf } from "./events.js";

export const TRANSCODE_REQUESTED_EVENT = "version.transcode_requested" as const;

export type TranscodeRequestPayload = EventPayload<typeof TRANSCODE_REQUESTED_EVENT>;

export async function enqueueTranscodeIn(tx: ScopedRepository, payload: TranscodeRequestPayload): Promise<void> {
  const [version] = await tx
    .select({ id: versions.id, eventSeq: versions.eventSeq })
    .from(versions)
    .where(eq(versions.id, payload.versionId))
    .limit(1);
  if (!version) throw new ReviewNotFoundError("version");
  await appendEvent(tx, {
    type: TRANSCODE_REQUESTED_EVENT,
    aggregate: { id: version.id, seq: version.eventSeq },
    actor: eventActorOf(SYSTEM_SOURCE("transcode_requested")),
    payload,
  });
}
