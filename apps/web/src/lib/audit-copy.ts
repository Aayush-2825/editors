/**
 * The audit log in words (B8). A row is told as who, did what, to what. What is not
 * named here is not shown: no action code, no free text of the row.
 */
import type { AuditLogEntry } from "@repo/shared";
import { money } from "./money";

const DID: Record<string, string> = {
  "access_request.status_updated": "answered an access request for",
  "asset.download_authorized": "downloaded",
  "billing.grace_extended": "gave more time to pay",
  "billing.invoice_created": "made an invoice",
  "billing.invoice_paid": "paid an invoice",
  "billing.invoice_voided": "voided an invoice",
  "billing.invoice_voided_stale": "voided an unpaid storage order",
  "billing.payment_confirmed": "confirmed a payment",
  "billing.payment_due": "sent a payment reminder",
  "billing.payment_duplicate": "received a payment twice",
  "billing.payment_failed": "reported a failed payment",
  "billing.payment_mismatch": "received a payment that does not match",
  "billing.payment_recorded": "recorded a payment",
  "billing.storage_purchase_requested": "ordered storage",
  "client.created": "added the client",
  "comment.audience_changed": "changed who sees",
  "comment.created": "commented on",
  "comment.reopened": "reopened",
  "comment.resolved": "resolved",
  "deliverable.delivered": "delivered",
  "deliverable.payable_editor_changed": "changed who is paid for",
  "deliverable.planned": "planned",
  "deliverable.reopened": "reopened",
  "guest.verified": "confirmed the address of",
  "invitation.resent": "sent the invitation again to",
  "ledger.earning_accrued": "recorded an earning for",
  "media.purged": "permanently deleted the files of",
  "member.access_changed": "changed the access of",
  "member.client_access_updated": "changed the projects of",
  "member.invitation_accepted": "accepted the invitation of",
  "member.invitation_canceled": "cancelled the invitation of",
  "member.invited": "invited",
  "member.removed": "removed",
  "member.role_updated": "changed the role of",
  "payout.ledger_adjusted": "adjusted the payout record of",
  "payout.profile_updated": "changed the payout details of",
  "payout.settings_updated": "changed the payout settings",
  "payout.tip_sent": "sent a tip to",
  "project.access_decided": "answered an access request for",
  "project.access_requested": "asked for access to",
  "project.client_access_updated": "changed client access to",
  "project.created": "created",
  "project.deleted": "deleted",
  "project.member_assigned": "added a member to",
  "project.placed": "moved",
  "project.restored": "restored",
  "project.updated": "updated",
  // Links were handed out for a batch. Whether the files were fetched is not known.
  "project_file.download_authorized": "requested raw file downloads from",
  "raw.assigned": "assigned",
  "raw.unassigned": "unassigned",
  "review.decided": "decided the review of",
  "review.requested": "asked for a review of",
  "review.reviewers_amended": "changed the reviewers of",
  "review.no_eligible_reviewers": "found no reviewer for",
  "review_request.cancelled": "cancelled the review of",
  "review_request.completed": "completed the review of",
  "review_request.created": "asked for a review of",
  "review_request.decided": "decided the review of",
  "review_request.no_eligible_reviewers": "found no reviewer for",
  "review_request.reviewer_ineligible": "dropped a reviewer of",
  "review_request.reviewers_amended": "changed the reviewers of",
  "review_request.superseded": "replaced the review of",
  "script.converted_to_project": "made a project from",
  "script.reviewed": "reviewed",
  "share_link.created": "made a share link for",
  "share_link.revoked": "revoked a share link for",
  "share_link.updated": "changed a share link for",
  "share_link.url_copied": "copied a share link for",
  "task.assigned": "assigned",
  "task.created": "created",
  "task.deleted": "deleted",
  "task.moved": "moved",
  "task.updated": "updated",
  "team_dashboard.exported": "exported the team report",
  "upload.aborted": "cancelled an upload to",
  "upload.expired": "let an upload expire in",
  "upload.rejected": "rejected an upload to",
  "version.client_visibility_changed": "changed whether the client sees",
  "version.download_access_changed": "changed downloading of",
  "version.failed": "could not process",
  "version.ready": "finished processing",
  "version.sent_to_client": "sent to the client",
  "version.upload_completed": "uploaded",
  "video.asset_archived": "archived",
  "video.asset_deleted": "deleted",
  "video.asset_restored": "restored",
  "video.asset_unarchived": "unarchived",
  "video.uploaded": "uploaded",
  "video.version_deleted": "deleted a version of",
  "video.version_restored": "restored a version of",
  "workflow_status.created": "added the status",
  "workspace.created": "created the workspace",
  "workspace.grace_read_only": "locked the workspace over an unpaid invoice",
  "workspace.past_due": "marked the workspace overdue",
  "workspace.payment_recorded": "recorded a payment for the workspace",
  "workspace.settings_updated": "changed the workspace settings",
  "workspace.setup_fee_recorded": "recorded the setup fee",
  "workspace.status_updated": "changed the workspace status",
  "workspace.storage_level_raised": "raised the storage warning",
};

/** Folders and files share their verbs. */
const DID_TO: Record<string, string> = { created: "created", uploaded: "uploaded", renamed: "renamed", moved: "moved", deleted: "deleted" };

export function auditDid(action: string, targetType?: string): string {
  // Of a raw file there is nothing but the file.
  if (action === "media.purged" && targetType === "project_file") return "permanently deleted";
  if (action.startsWith("payout.request")) return "moved a payout request of";
  if (action.startsWith("project.access_request_")) return "answered an access request for";
  if (Object.hasOwn(DID, action)) return DID[action]!;
  const [kind, verb = ""] = action.split(".");
  const isThing = kind === "project_container" || kind === "project_file" || kind === "raw_folder";
  return isThing && Object.hasOwn(DID_TO, verb) ? DID_TO[verb]! : "made a change to";
}

/** These say the whole thing: no target follows. */
export const standsAlone = (action: string) =>
  action.startsWith("workspace.") || action.startsWith("billing.") || action === "payout.settings_updated" || action === "team_dashboard.exported";

export function auditActor({ kind, name }: AuditLogEntry["actor"]): string {
  if (kind === "platform") return "Codec support";
  if (kind === "system") return "Codec Studio";
  if (kind === "guest") return name ? `${name} (guest)` : "A guest";
  return name ?? "A former member";
}

const NOUN: Record<string, string> = {
  client: "a client",
  comment: "a comment",
  deliverable: "a video",
  video_asset: "a video",
  guest: "a guest",
  invitation: "an invitation",
  member: "a member",
  project: "a project",
  project_container: "a folder",
  project_file: "a file",
  raw_folder: "a folder",
  review_request: "a video",
  script: "a script",
  share_link: "a video",
  task: "a task",
  upload_session: "a project",
  version: "a video",
  video_version: "a video",
  workflow_status: "a status",
};

/** Never empty: a thing with no name left is said by its kind. */
export const auditTargetName = ({ type, name }: AuditLogEntry["target"]) =>
  name ?? (Object.hasOwn(NOUN, type) ? NOUN[type]! : "something");

export function auditHref({ type, projectId, versionId }: AuditLogEntry["target"]): string | null {
  if (!projectId) return null;
  const project = `/projects/${encodeURIComponent(projectId)}`;
  // What is deleted has no page of its own left to open.
  return versionId && type !== "project" ? `${project}/videos/${encodeURIComponent(versionId)}` : project;
}

const word = (value: string | boolean) =>
  typeof value === "boolean" ? (value ? "on" : "off") : /^\d{4}-\d\d-\d\dT/.test(value) ? new Date(value).toLocaleDateString() : value.replaceAll("_", " ");

/** Before and after, and the amount where the server sent one (the owner alone). */
export function auditDetail({ change, metadata, target }: AuditLogEntry): string {
  const parts: string[] = [];
  if (change) parts.push(`${word(change.from)} → ${word(change.to)}`);
  if (typeof metadata.amountCents === "number") {
    parts.push(money(metadata.amountCents, typeof metadata.currency === "string" ? metadata.currency : "USD"));
  }
  if (target.projectName && target.projectName !== target.name) parts.push(target.projectName);
  return parts.join(" · ");
}
