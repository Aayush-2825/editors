/**
 * The only words shown for a refusal (DESIGN_SYSTEM 7). A server message is
 * never rendered: an unknown code gets the caller's fixed sentence, or one
 * generic one. `codec/no-raw-error-message` enforces it.
 */
import { REVIEW_OPEN_REASON } from "@repo/shared";
import { ApiClientError } from "@/lib/api-client";

export const GENERIC_ERROR = "Something went wrong. Try again.";

/** For staff whose role is not known where it is said; `readOnlyReason` where it is. */
export const READ_ONLY = "This workspace is read-only. Contact your workspace owner.";
/**
 * Why a button is off in a locked workspace. The owner is whoever the workspace's `_perm`
 * lets see billing (`view_billing`); nobody else is told of it.
 */
export const readOnlyReason = (isOwner: boolean): string =>
  isOwner ? "This workspace is read-only. Open Billing to fix it." : READ_ONLY;
/** For clients and guests: why is the studio's own business. */
export const OUTSIDE_READ_ONLY = "This workspace is read-only right now. You can still watch.";

const DISABLED_BY_ACTION: Record<string, string> = {
  "archive:state": "This video is already archived.",
  "unarchive:state": "This video is not archived.",
  "resolve:state": "This note was deleted.",
  "comment:state": "Notes can no longer be added here.",
  "approve:state": "You have already decided on this review.",
  "request_review_internal:state": "Upload a new version to ask for another review.",
  "request_review_client:state": "The team has to approve this version first.",
  "deliver:state": "Only an approved video can be delivered.",
  "amend_reviewers:state": "This review has closed.",
  "cancel_request:state": "This review has closed.",
  "request_changes:state": "You have already decided on this review.",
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
  UNAUTHORIZED: "Sign in to continue.",
  RATE_LIMITED: "Too many attempts. Try again in a few minutes.",
  AUTH_TEMPORARILY_UNAVAILABLE: "Sign-in is briefly unavailable. Try again in a minute.",
  EMAIL_NOT_VERIFIED: "Verify your email first.",
  EMAIL_UNVERIFIED: "Confirm your email first: open the link we sent you, then accept the invitation.",
  INVITE_REQUIRED: "Sign-up needs a valid invitation.",
  INVITE_ONLY: "Sign-up needs a valid invitation.",
  INVALID_NAME: "Use a name of 1 to 100 characters without links or special characters.",
  VALIDATION_ERROR: "Check the details and try again.",
  INVALID_CURSOR: "This list changed. Reload and try again.",
  WORKSPACE_SUSPENDED: "This workspace is suspended.",
  SYSTEM_TRANSITION: "This status is set by the review flow.",
  INVALID_TRANSITION: "Not available in its current state.",
  SHARE_LINK_EXPIRED: "This link has expired. Ask the studio for a new one.",
  CODE_INVALID: "That code is not right. Check the email and try again.",
  CODE_EXPIRED: "That code no longer works. Send a new one.",
  CODE_LOCKED: "That code no longer works. Send a new one.",
  CODE_RATE_LIMITED: "Too many codes were sent. Try again later.",
  MAIL_UNAVAILABLE: "The code could not be sent. Try again in a moment.",
  HLS_NOT_READY: "The preview will be ready shortly.",
  INVALID_PASSCODE: "That passcode is not right.",
  GUEST_LIMIT_REACHED: "Too many new people have opened this link. Try again in an hour.",
  GUEST_SESSION_REQUIRED: "Enter your name and email first.",
  SOLE_OWNER_MUST_TRANSFER: "Transfer ownership before deleting your account.",
  LEDGER_ENTRIES_EXIST: "This has payout ledger entries and cannot be deleted.",
  PROJECT_HAS_REVIEW_HISTORY: "This project has review history and cannot be deleted.",
  PROJECT_HAS_APPROVED_DELIVERABLES: "This project has approved videos and cannot be deleted.",
  INVOICE_NOT_PAYABLE: "This invoice is already paid or was cancelled.",
  PAYMENT_IN_PROGRESS: "A payment is being confirmed. This can take a few minutes.",
  PAYMENT_PROVIDER_UNAVAILABLE: "The payment page couldn't be opened. Try again.",
  PROVIDER_NOT_AVAILABLE: "This payment method isn't available for your currency.",
  PLAN_INVOICED_AUTOMATICALLY: "Your plan is invoiced every month. There is nothing to pay now.",
  ATTEMPT_NOT_RECORDABLE: "The provider hasn't reported this payment as paid, or it is already settled.",
  PERIOD_DAY_FIXED: "The billing day can't be changed once it is set.",
  PERIOD_DAY_REQUIRED: "Choose the day of the month the period starts on.",
  SETUP_FEE_SETTLED: "The setup fee is already paid or waived.",
  SETUP_FEE_PRICE_NOT_SET: "Set the setup fee's amount first.",
  ATTEMPT_NOT_FOUND: "That payment is no longer there.",
  ATTEMPT_NOT_RESOLVABLE: "This payment needs no attention.",
  RECEIPT_NOT_FOUND: "There is no receipt until the invoice is paid.",
  SETUP_FEE_INVOICED: "The setup fee has an open invoice. Record the payment there, or void it first.",
  INVOICE_NOT_VOIDABLE: "A paid invoice cannot be voided.",
  INVOICE_NOT_FOUND: "That invoice is no longer there.",
  GRACE_NOT_LATER: "Choose a later day than the one it locks on now.",
  WORKSPACE_SLUG_EXISTS: "That address is already taken.",
  WORKSPACE_NOT_FOUND: "That workspace is no longer there.",
  INVITATION_NOT_PENDING: "There is no invitation to send again. This workspace may already have an owner.",
  INVITATION_NOT_FOUND: "That invitation is no longer there.",
  INVITATION_SEND_CONFLICT: "It was being sent at the same moment. Try again.",
  STORAGE_INVOICE_LIMIT: "There are too many open storage invoices. Settle one first.",
  PLAN_PRICE_NOT_SET: "Your plan has no price yet. Contact support to arrange payment.",
  STORAGE_PRICE_NOT_SET: "Extra storage has no price yet. Contact support to add it.",
  REVIEWER_NOT_ELIGIBLE: "Those reviewers cannot be assigned to this review.",
  REVIEW_OPEN: REVIEW_OPEN_REASON,
  REVIEW_OPTION_NOT_ALLOWED: "That approval rule is not allowed here.",
  REQUEST_ALREADY_OPEN: "This version already has an open review.",
  CLIENT_VISIBILITY_REQUIRED: "Allow the client to see this version to send it for review.",
  CLIENT_RECIPIENT_REQUIRED: "Choose a client contact or add an email address.",
  EMPTY_SCOPE: "Nothing here is visible to the client yet. Share a version with the client first.",
  LINK_URL_UNAVAILABLE: "This link was made before links could be copied again. Create a new one.",
  SHARE_LINK_NOT_FOUND: "This link is not available.",
  SHARE_SCOPE_INCOMPLETE: "Choose what to share.",
  ASSET_NOT_FOUND: "This video is no longer available.",
  VIDEO_NOT_FOUND: "This video is no longer available.",
  REASON_REQUIRED: "Say why, or leave a note on this version, before requesting changes.",
  REQUEST_CLOSED: "This review has already closed. Showing the latest.",
  ALREADY_DECIDED: "You have already decided on this review.",
  IDEMPOTENCY_KEY_REUSED: GENERIC_ERROR,
  IDEMPOTENCY_KEY_REQUIRED: GENERIC_ERROR,
  SEAT_DECIDED: "A reviewer who has decided cannot be removed.",
  PROJECT_CHANGED: "The video moved to another project. Try again.",
  PAYEE_NOT_EDITOR: "Earnings can only go to an editor who works on this video.",
  EARNING_ACCRUED: "This video's earning is already in the payout ledger.",
  TASK_CLOSED: "This task is delivered or archived; reopen it before adding a video.",
  UPLOAD_EXPIRED: "This upload has expired.",
  UPLOAD_NOT_OPEN: "This upload is no longer open.",
  UPLOAD_COMPLETING: "This upload is being completed.",
  UPLOAD_SIZE_MISMATCH: "The uploaded file does not match the declared size.",
  UPLOAD_TYPE_MISMATCH: "The uploaded file does not match the declared type.",
  // Which of its reasons it was: `restoreErrorCopy`.
  RESTORE_CONFLICT: "This cannot be restored: the place it was in is gone or taken.",
  SCRIPT_NEEDS_PROJECT: "Add this script to a project before asking for a review.",
  SCRIPT_ARCHIVED: "This script is archived.",
  STORYBOARD_EMPTY: "Add at least one frame before publishing.",
  FRAME_LIMIT: "A board holds up to 300 frames.",
  HAS_REVIEW_HISTORY: "This has been reviewed, so it stays in its project. Archive it instead.",
  CLIENT_COMMENT_NEEDS_VERSION: "Publish a version the client can see first.",
  IMAGE_REJECTED: "Use a PNG, JPEG or WebP image up to 25 MB.",
  STORYBOARD_NOT_FOUND: "This board is no longer available.",
  FRAME_NOT_FOUND: "That frame is no longer there.",
  NEIGHBOUR_MOVED: "The board changed while you moved that. Showing the latest order.",
  EXPORT_NOT_FOUND: "That file is no longer available. Make it again.",
  STORYBOARD_EXPORT_PENDING: "Wait for the files you asked for to finish.",
  STORYBOARD_ARCHIVED: "This board is archived. Unarchive it to change it.",
  STORYBOARD_NOT_ARCHIVED: "This board is not archived.",
  IMAGE_NOT_FOUND: "That image is no longer there.",
  CANVAS_LIMIT: "This canvas is full. Remove something first.",
  CANVAS_NOTHING_VISIBLE: "Nothing here can be shown to the client yet. Share a video, script or storyboard first.",
  CANVAS_NOT_FOUND: "This canvas is no longer available.",
  PUBLICATION_NOT_FOUND: "This is no longer shared.",
  CANVAS_ITEM_NOT_FOUND: "That card is no longer there.",
  CANVAS_EDGE_NOT_FOUND: "That arrow is no longer there.",
  CANVAS_TARGET_NOT_FOUND: "What you tried to add is not available.",
  CANVAS_PUBLICATION_LIMIT: "This canvas has been published as often as it can be.",
  CANVAS_CARD_CHANGED: "The canvas changed while you were writing. Your text is kept; check the card and post again.",
  NOT_A_NOTE: "Only a note has text to change.",
  SCRIPT_NOT_ARCHIVED: "This script is not archived.",
  SCRIPT_NOT_FOUND: "This script is no longer available.",
  VERSION_NOT_FOUND: "This version is no longer available.",
  STATUS_SET_BY_REVIEW: "Approved is set when a review is approved.",
  SCRIPT_HAS_REVIEW_HISTORY: "This has been reviewed, so it stays in its project. Archive it instead.",
  SCRIPT_MEMBER_INVALID: "Someone chosen is not in this workspace any more.",
  LIVE_SCRIPT_UNAVAILABLE: "The live script cannot be reached. Try again in a moment.",
  SCRIPT_TOO_LARGE: "This script is too large. Remove some of it and try again.",
  DOCUMENT_TOO_LARGE: "This script is too large. Remove some of it and try again.",
  MENTION_NOT_VISIBLE: "Someone you mentioned cannot see this comment. Remove the mention or change who can see it.",
  NOT_CLIENT_COMMENT: "Only a note the client can read has a team thread.",
  TEAM_THREAD: "A team thread about a client's note stays with the team.",
  BLOCK_NOT_FOUND: "That part of the script is no longer there.",
  TASK_NOT_FOUND: "This task is no longer available.",
  THREAD_INTERNAL: "Show the first note of the thread to the client before a reply to it.",
  SCRIPT_CONTENT_NOT_ACCEPTED: "A script's text is saved as you type. Reload the page and try again.",
  STORAGE_UNAVAILABLE: "Storage is unreachable. Try again.",
  CONTAINER_NAME_TAKEN: "A folder with this name is already here.",
  CONTAINER_DEPTH_LIMIT: "Folders can go five levels deep.",
  CONTAINER_LIMIT: "This client has the most folders it can have.",
  CONTAINER_MOVE_INVALID: "A folder cannot move into itself or to another client.",
  CONTAINER_NOT_EMPTY: "Move or delete what is inside first.",
  RAW_FOLDER_NAME_TAKEN: "A folder with this name is already here.",
  RAW_FOLDER_DEPTH_LIMIT: "Folders can go eight levels deep.",
  RAW_FOLDER_LIMIT: "This project has the most folders it can have.",
  RAW_MOVE_INVALID: "A folder cannot move into itself.",
  ASSIGNEE_NOT_IN_PROJECT: "Add this person to the project first.",
  MEDIA_UNAVAILABLE: "There is no preview of this file.",
  PROJECT_MOVED: "Someone else moved this project. Showing where it is now.",
  PROJECT_NOT_FOUND: "This project is no longer available.",
  CLIENT_NOT_FOUND: "This client is no longer available.",
  IDEMPOTENCY_IN_PROGRESS: "This request is already being processed.",
  DM_POLICY_BLOCKED: "Direct messages between editors and scriptwriters need a shared project.",
  INVALID_RECIPIENT: "You cannot message yourself.",
};

/** A refusal whose sentence the web app wrote itself, so `errorCopy` may show it. */
export class CopyError extends Error {}

/** The sentence for a failed request. */
export function errorCopy(error: unknown, fallback: string = GENERIC_ERROR): string {
  // eslint-disable-next-line codec/no-raw-error-message -- CopyError is web-authored copy
  if (error instanceof CopyError) return error.message;
  if (!(error instanceof ApiClientError)) return fallback;
  if (error.reason === "read_only") return READ_ONLY;
  if (error.reason === "email_unverified") return "Confirm your email first.";
  // The same code for a minute's wait and for a day's.
  if (error.code === "CODE_RATE_LIMITED" && (error.retryAfterSeconds ?? Infinity) <= 60) {
    return "A code was sent a moment ago. Try again in a minute.";
  }
  return BY_CODE[error.code] ?? fallback;
}

/** `disabledCopy` for clients and guests. */
export const outsideDisabledCopy = (action: string, reason: string): string =>
  reason === "read_only" ? OUTSIDE_READ_ONLY : disabledCopy(action, reason);

/** `errorCopy` for clients and guests. */
export function outsideErrorCopy(error: unknown, fallback?: string): string {
  const isReadOnly = error instanceof ApiClientError && (error.reason === "read_only" || error.code === "WORKSPACE_READ_ONLY");
  if (isReadOnly) return OUTSIDE_READ_ONLY;
  // They choose no audience, so are not told to change it.
  if (error instanceof ApiClientError && error.code === "MENTION_NOT_VISIBLE") return "Someone you mentioned cannot see this comment. Remove the mention and post again.";
  return errorCopy(error, fallback);
}
