import { ApiClientError } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";

/**
 * Message for a refused task move (F9). The board has already snapped back.
 * - SYSTEM_TRANSITION: the column is set by the review flow, not by dragging.
 * - STALE_RESOURCE: someone else changed the task; the caller reloads the board.
 */
export function taskMoveErrorMessage(err: unknown): string {
  if (err instanceof ApiClientError) {
    if (err.code === "SYSTEM_TRANSITION") {
      return "This column is set by the review flow. Request a review on the deliverable instead.";
    }
    if (err.code === "STALE_RESOURCE") {
      return "This task changed. The board has been refreshed.";
    }
    return errorCopy(err, "Could not move the task.");
  }
  return "Transition not allowed for your role.";
}
