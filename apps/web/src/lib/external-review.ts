/** The client and guest version projection in the shape the player reads. */
import type { ClientVersionRow } from "@/lib/api-client";

export function toPlayerVersion(version: ClientVersionRow) {
  return {
    id: version.id,
    versionNumber: version.versionNumber,
    fpsNum: version.fpsNum,
    fpsDen: version.fpsDen,
    durationFrames: version.durationFrames,
    width: version.width,
    height: version.height,
    transcodeStatus: version.processingStatus === "trashed" ? "failed" : version.processingStatus,
    // Whatever reaches a client or guest has been shared with them.
    isClientVisible: true,
  } as const;
}
