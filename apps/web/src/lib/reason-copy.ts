/**
 * The only words shown for a refusal (DESIGN_SYSTEM 7). A server message is
 * never rendered: an unknown code gets one generic sentence.
 */
import { ApiClientError } from "@/lib/api-client";

export const GENERIC_ERROR = "Something went wrong. Try again.";

const READ_ONLY = "This workspace is read-only until billing is settled.";

const DISABLED_BY_ACTION: Record<string, string> = {
  "archive:state": "This video is already archived.",
  "resolve:state": "This note was deleted.",
  "comment:state": "Notes can no longer be added here.",
};

const DISABLED_BY_REASON: Record<string, string> = {
  read_only: READ_ONLY,
  state: "Not available in its current state.",
};

/** Why a control is shown but disabled, from `_perm.denied`. */
export function disabledCopy(action: string, reason: string): string {
  return DISABLED_BY_ACTION[`${action}:${reason}`] ?? DISABLED_BY_REASON[reason] ?? "Not available right now.";
}

const BY_CODE: Record<string, string> = {
  STALE_RESOURCE: "Someone else changed this. Showing the latest.",
  INVALID_TRANSITION: "This has already changed. Showing the latest.",
  MEMBER_CHANGED: "This person's membership changed. Showing the latest.",
  FRAME_OUT_OF_RANGE: "That frame is past the end of the video.",
  WORKSPACE_READ_ONLY: READ_ONLY,
  REPLY_DEPTH: "Reply to the first note of the thread.",
  COMMENT_NOT_FOUND: "That note is no longer available.",
  NOT_FOUND: "This is no longer available.",
  FORBIDDEN: "You do not have permission to do that.",
  QUOTA_EXCEEDED: "The workspace is out of storage.",
  TOO_MANY_OPEN_UPLOADS: "Finish or cancel an upload before starting another.",
  DELIVERABLE_DELIVERED: "This video is delivered; reopen it to add a version.",
  DELIVERABLE_ARCHIVED: "This video is archived.",
  UNSUPPORTED_MEDIA_TYPE: "This file type cannot be uploaded as a video.",
};

/** The sentence for a failed request. */
export function errorCopy(error: unknown): string {
  if (!(error instanceof ApiClientError)) return GENERIC_ERROR;
  if (error.reason === "read_only") return READ_ONLY;
  return BY_CODE[error.code] ?? GENERIC_ERROR;
}
