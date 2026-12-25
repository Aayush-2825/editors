import { ApiClientError } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";

/** The column is set by the review flow, not by dragging. */
export const SET_BY_REVIEW = "This column is set by the review flow. Request a review on the deliverable instead.";

/** Said for a refused move, over the board as it was read again (HUB-PLAN §5.4). */
const MOVE_COPY: Record<string, string> = {
  SYSTEM_TRANSITION: SET_BY_REVIEW,
  STALE_RESOURCE: "This task changed. The board has been refreshed.",
  NEIGHBOUR_MOVED: "Someone else moved a card here. Showing the latest order.",
  INVALID_TRANSITION: "This task cannot go to that column.",
  TASK_NOT_FOUND: "This task is no longer available.",
  STATUS_NOT_FOUND: "That column is no longer there.",
};

/** After a move, agreed to or refused, when there is no latest order to show. */
export const BOARD_UNREAD = "The board could not be read again. Reload the page to see where the card is.";

export function taskMoveErrorMessage(error: unknown): string {
  const known = error instanceof ApiClientError ? MOVE_COPY[error.code] : undefined;
  return known ?? errorCopy(error, "Could not move the task. Try again.");
}
