/**
 * Value sets for the review, upload and guest tables (ARCHITECTURE §7.1, §7.2, D18).
 * The database CHECK constraints are built from these lists. Lists that mirror a
 * domain machine must equal its states (alignment test in `@repo/domain`).
 */

/** `versions.review_status` and `deliverables.status`. Equals `VERSION_REVIEW_STATUSES`. */
export const REVIEW_STATUSES = [
  "draft",
  "in_review",
  "changes_requested",
  "internal_approved",
  "approved",
  "superseded",
] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

/** `versions.processing_status`. Equals `VERSION_PROCESSING_STATUSES`. */
export const PROCESSING_STATUSES = ["uploading", "processing", "ready", "failed", "trashed"] as const;
export type ProcessingStatus = (typeof PROCESSING_STATUSES)[number];

/** `review_requests.status`. Equals `REVIEW_REQUEST_STATUSES`. */
export const REVIEW_REQUEST_STATES = [
  "open",
  "approved",
  "changes_requested",
  "cancelled",
  "superseded",
  "expired",
] as const;
export type ReviewRequestState = (typeof REVIEW_REQUEST_STATES)[number];

/** Version review status a request returns to when cancelled (`review_requests.status_before`). */
export const REVIEW_REQUEST_STATUS_BEFORE = ["draft", "internal_approved"] as const;
export type ReviewRequestStatusBefore = (typeof REVIEW_REQUEST_STATUS_BEFORE)[number];

export const REVIEW_STAGES = ["internal", "client"] as const;
export type ReviewStageValue = (typeof REVIEW_STAGES)[number];

export const APPROVAL_RULES = ["any", "all"] as const;
export type ApprovalRuleValue = (typeof APPROVAL_RULES)[number];

/** How many of the people asked have to approve, in the words of the interface. */
export const APPROVAL_RULE_LABEL: Record<ApprovalRuleValue, string> = {
  any: "Any one reviewer",
  all: "Everyone must approve",
};

export const REVIEWER_STATES = ["pending", "approved", "changes_requested", "ineligible"] as const;
export type ReviewerState = (typeof REVIEWER_STATES)[number];

export const REVIEW_DECISION_VALUES = ["approve", "request_changes"] as const;
export type ReviewDecisionValue = (typeof REVIEW_DECISION_VALUES)[number];

export const DECIDED_BY_KINDS = ["member", "client", "guest"] as const;
export type DecidedByKind = (typeof DECIDED_BY_KINDS)[number];

/**
 * Stored `share_links.status`. `expired` is derived from `expires_at`, so the
 * column holds only these; together with `expired` they equal `SHARE_LINK_STATUSES`.
 */
export const SHARE_LINK_STORED_STATUSES = ["active", "revoked"] as const;
export type ShareLinkStoredStatus = (typeof SHARE_LINK_STORED_STATUSES)[number];

/** `share_links.passcode_algo`: `sha256` on links made before B6a, until the next right entry. */
export const PASSCODE_ALGOS = ["sha256", "argon2id"] as const;
export type PasscodeAlgo = (typeof PASSCODE_ALGOS)[number];

/** `share_links.scope_type`; each type has its own typed columns (§7.1). */
export const SHARE_LINK_SCOPE_TYPES = ["deliverable", "folder", "project"] as const;
/** Characters of the name staff give a link in the registry. */
export const SHARE_LINK_LABEL_LENGTH = 120;
export type ShareLinkScopeType = (typeof SHARE_LINK_SCOPE_TYPES)[number];

/** `comments.audience` (D9). The API still names it `visibility` on the wire. */
export const COMMENT_AUDIENCES = ["internal", "client"] as const;
export type CommentAudience = (typeof COMMENT_AUDIENCES)[number];

export const UPLOAD_SESSION_INTENTS = ["new_version", "new_deliverable", "project_file"] as const;
export type UploadSessionIntent = (typeof UPLOAD_SESSION_INTENTS)[number];

export const UPLOAD_SESSION_STATUSES = ["open", "completing", "completed", "aborted", "expired"] as const;
export type UploadSessionStatus = (typeof UPLOAD_SESSION_STATUSES)[number];

/** Non-reviewable files kept beside deliverables (`project_files.kind`). */
export const PROJECT_FILE_KINDS = ["raw", "reference", "music", "doc", "other"] as const;
export type ProjectFileKind = (typeof PROJECT_FILE_KINDS)[number];

/** The poster and 720p preview of a project file (`project_file_media.status`). */
export const PROJECT_FILE_MEDIA_STATUSES = ["pending", "processing", "ready", "failed", "unsupported"] as const;
export type ProjectFileMediaStatus = (typeof PROJECT_FILE_MEDIA_STATUSES)[number];

export const IDEMPOTENCY_KEY_STATUSES = ["in_progress", "completed"] as const;
export type IdempotencyKeyStatus = (typeof IDEMPOTENCY_KEY_STATUSES)[number];

/** D18: ids are `text` holding a UUID string; new tables enforce it with this pattern. */
export const UUID_TEXT_PATTERN =
  "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";
