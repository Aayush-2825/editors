/**
 * `version.processing` moves made by the upload routes. Status changes only
 * through the machine, with the row version that was read under the same
 * transaction.
 */
import { versions, type ScopedRepository } from "@repo/db";
import {
  SYSTEM_ACTOR,
  versionProcessingMachine,
  type VersionProcessingCommand,
} from "@repo/domain";
import { ApiHttpError } from "../lib/errors.js";
import { toVersionWire } from "../lib/media-wire.js";
import { versioned } from "./support.js";

const notFound = () => new ApiHttpError(404, "VIDEO_NOT_FOUND", "Video version not found.");

export async function moveProcessing(
  tx: ScopedRepository,
  version: typeof versions.$inferSelect,
  commands: readonly VersionProcessingCommand[],
  set: { sizeBytes?: number; transcodeError?: string } = {},
) {
  let status = version.processingStatus;
  for (const command of commands) {
    status = versionProcessingMachine.transition({
      from: status,
      command,
      actor: SYSTEM_ACTOR,
    }).to;
  }
  const updated = await versioned("version", toVersionWire, notFound, () =>
    tx.updateVersioned(versions, {
      id: version.id,
      expectedRowVersion: version.rowVersion,
      set: { ...set, processingStatus: status, updatedAt: new Date() },
    }),
  );
  return updated;
}
