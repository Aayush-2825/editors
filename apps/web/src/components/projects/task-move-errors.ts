import type { WorkflowSystemCategory } from "@repo/shared";
import { ApiClientError } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";

/** Lanes that only the review flow puts a card into (ARCHITECTURE §4.3). */
export const REVIEW_LANES: readonly WorkflowSystemCategory[] = ["in_review", "changes_requested", "approved"];

/** For those lanes only: asking for a review is what leads there. */
export const SET_BY_REVIEW = "This column is set by the review flow. Request a review on the deliverable instead.";

/** The one other move that the system keeps to itself: from in review or approved to in progress. */
export const BACK_BY_ITSELF = "A task goes back to this column by itself, when its review is cancelled or a new version is uploaded.";

/** Said for a refused move, over the board as it was read again (HUB-PLAN §5.4). */
const MOVE_COPY: Record<string, string> = {
  STALE_RESOURCE: "This task changed. The board has been refreshed.",
  NEIGHBOUR_MOVED: "Someone else moved a card here. Showing the latest order.",
  INVALID_TRANSITION: "This task cannot go to that column.",
  TASK_NOT_FOUND: "This task is no longer available.",
  STATUS_NOT_FOUND: "That column is no longer there.",
};

/** After a move, agreed to or refused, when there is no latest order to show. */
export const BOARD_UNREAD = "The board could not be read again. Reload the page to see where the card is.";

/** `to` is where the card was headed: why the system keeps a lane to itself differs. */
export function taskMoveErrorMessage(error: unknown, to: WorkflowSystemCategory | undefined): string {
  const code = error instanceof ApiClientError ? error.code : undefined;
  if (code === "SYSTEM_TRANSITION" && to) return REVIEW_LANES.includes(to) ? SET_BY_REVIEW : BACK_BY_ITSELF;
  const known = code === undefined ? undefined : MOVE_COPY[code];
  return known ?? errorCopy(error, "Could not move the task. Try again.");
}
