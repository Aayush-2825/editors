/** B8: every row says who and what, and nothing a workspace user may not read. */
import { auditDid } from "@/lib/audit-copy";
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuditLogEntry } from "@repo/shared";
import { AuditList } from "@/components/audit/audit-list";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({ pageAuditLogs: vi.fn() }));
vi.mock("@/lib/api-client", () => ({ api: mocks }));

const entry = (over: Partial<AuditLogEntry> & Pick<AuditLogEntry, "id" | "action">): AuditLogEntry => ({
  workspaceId: "w1",
  actorUserId: null,
  targetType: "project",
  targetId: "p1",
  ipAddress: null,
  userAgent: null,
  metadata: {},
  createdAt: "2026-12-20T10:00:00.000Z",
  actor: { kind: "member", id: "u1", name: "Maya" },
  target: { type: "project", id: "p1", name: "Launch", projectId: "p1", projectName: "Launch", deliverableId: null, versionId: null },
  change: null,
  ...over,
});

const rows = async (...auditLogs: AuditLogEntry[]) => {
  mocks.pageAuditLogs.mockResolvedValue({ auditLogs, nextCursor: null });
  renderWithTooltips(<AuditList />);
  return within(await screen.findByRole("list", { name: "Audit log" })).getAllByRole("listitem");
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("audit log", () => {
  it("says who did what to what, with a link and before and after", async () => {
    const [row] = await rows(entry({ id: "1", action: "project.updated", change: { from: "planning", to: "in_progress" } }));
    expect(row!.textContent).toContain("Maya updated Launch");
    expect(row!.textContent).toContain("planning → in progress");
    expect(within(row!).getByRole("link", { name: "Launch" }).getAttribute("href")).toBe("/projects/p1");
  });

  it("names no platform person, address, reason or payment reference, whatever a row carries", async () => {
    const [row] = await rows(
      entry({
        id: "1",
        action: "workspace.status_updated",
        actor: { kind: "platform", id: "admin-1", name: "Adele Admin" },
        ipAddress: "203.0.113.9",
        userAgent: "Mozilla/5.0 secret",
        metadata: { reason: "chargeback fraud", externalId: "pi_123", note: "internal" },
        target: { type: "workspace", id: "w1", name: null, projectId: null, projectName: null, deliverableId: null, versionId: null },
      }),
    );
    expect(row!.textContent).toContain("Codec support changed the workspace status");
    for (const hidden of ["Adele", "203.0.113.9", "Mozilla", "chargeback", "pi_123", "internal", "admin-1"]) {
      expect(document.body.textContent).not.toContain(hidden);
    }
  });

  it("has an actor and a target on every row, whatever is unknown", async () => {
    const gone = { name: null, projectId: null, projectName: null, deliverableId: null, versionId: null };
    const [removed, guest, unknown] = await rows(
      entry({ id: "1", action: "task.deleted", actor: { kind: "member", id: "u9", name: null }, target: { type: "task", id: "t1", ...gone } }),
      entry({ id: "2", action: "comment.created", actor: { kind: "guest", id: "g1", name: null }, target: { type: "comment", id: "c1", ...gone } }),
      entry({ id: "3", action: "something.new", actor: { kind: "system", id: "cron", name: null }, target: { type: "odd", id: "o1", ...gone } }),
    );
    expect(removed!.textContent).toContain("A former member deleted a task");
    expect(guest!.textContent).toContain("A guest commented on a comment");
    expect(unknown!.textContent).toContain("Codec Studio recorded “Something new”");
    expect(unknown!.textContent).not.toContain("something.new");
  });

  it("says when the files of something deleted are gone for good", async () => {
    const system = { kind: "system", id: "media_purge", name: null } as const;
    const gone = { name: null, projectId: "p1", projectName: "Launch", deliverableId: null, versionId: null };
    const purged = await rows(
      ...(["video_asset", "version", "project_file"] as const).map((type) =>
        entry({ id: type, action: "media.purged", actor: system, target: { type, id: "x", ...gone } }),
      ),
    );
    expect(purged.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Codec Studio permanently deleted the files of a video"),
      expect.stringContaining("Codec Studio permanently deleted the files of a video"),
      expect.stringContaining("Codec Studio permanently deleted a file"),
    ]);
  });

  it("says that raw files were asked for, not that they arrived", async () => {
    const [row] = await rows(entry({ id: "1", action: "project_file.download_authorized", metadata: { count: 200 } }));
    expect(row!.textContent).toContain("Maya requested raw file downloads from Launch");
    expect(row!.textContent).not.toContain("made a change");
  });

  it("names an earning, what was restored and an exported report", async () => {
    const [earning, project, video, version, report] = await rows(
      entry({ id: "1", action: "ledger.earning_accrued" }),
      entry({ id: "2", action: "project.restored" }),
      entry({ id: "3", action: "video.asset_restored" }),
      entry({ id: "4", action: "video.version_restored" }),
      entry({ id: "5", action: "team_dashboard.exported", target: { type: "workspace", id: "w1", name: null, projectId: null, projectName: null, deliverableId: null, versionId: null } }),
    );
    expect(earning!.textContent).toContain("Maya recorded an earning for Launch");
    expect(project!.textContent).toContain("Maya restored Launch");
    expect(video!.textContent).toContain("Maya restored Launch");
    expect(version!.textContent).toContain("Maya restored a version of Launch");
    expect(report!.textContent).toMatch(/^Maya exported the team report(?! something)/);
  });

  it("shows an amount only where the server sent one", async () => {
    const [paid] = await rows(entry({ id: "1", action: "billing.invoice_paid", metadata: { amountCents: 5000, currency: "USD" } }));
    expect(paid!.textContent).toMatch(/50\.00/);
  });
});

/** Every action the server writes (apps/api, apps/worker, packages/auth and packages/db). */
const WRITTEN = `access_request.status_updated account.linked asset.download_authorized auth.email_verified auth.password_reset
auth.session.created auth.session.revoked billing.grace_extended billing.grace_reminder billing.invoice_created billing.invoice_paid
billing.invoice_voided billing.invoice_voided_stale billing.payment_confirmed billing.payment_due billing.payment_duplicate
billing.payment_failed billing.payment_mismatch billing.payment_recorded billing.storage_purchase_requested canvas.changed
canvas.items_deleted canvas.published canvas.withdrawn client.created comment.audience_changed comment.created comment.mentioned
comment.reopened comment.resolved deliverable.delivered deliverable.payable_editor_changed deliverable.planned deliverable.reopened
delivery.sent_to_client guest.verified invitation.resent ledger.earning_accrued media.purged member.access_changed
member.client_access_updated member.invitation_accepted member.invitation_canceled member.invited member.removed member.role_updated
payout.ledger_adjusted payout.profile_updated payout.request_approved payout.request_paid payout.request_rejected
payout.request_submitted payout.settings_updated payout.tip_sent platform.admin_seeded project.access_decided
project.access_request_approved project.access_requested project.client_access_updated project.created project.deleted
project.member_assigned project.placed project.restored project.updated project_container.created project_container.deleted
project_container.moved project_container.renamed project_container.restored project_file.deleted project_file.download_authorized
project_file.moved project_file.preview_requested project_file.renamed project_file.restored project_file.uploaded raw.assigned
raw.unassigned raw_folder.created raw_folder.deleted raw_folder.moved raw_folder.renamed raw_folder.restored review.cancelled
review.completed review.decided review.no_eligible_reviewers review.requested review.reviewers_amended review.superseded
review_request.cancelled review_request.completed review_request.created review_request.decided
review_request.no_eligible_reviewers review_request.reviewer_ineligible review_request.reviewers_amended review_request.superseded
script.access_changed script.archived script.client_visibility_changed script.converted script.converted_to_project script.created
script.deleted script.moved script.restored script.reviewed script.unarchived script.version_published seed.completed share_link.created
share_link.revoked share_link.updated share_link.url_copied storyboard.archived storyboard.created storyboard.deleted
storyboard.export_requested storyboard.exported storyboard.image_uploaded storyboard.unarchived storyboard.version_published
storyboard.visibility_changed subscription.overage_disabled subscription.overage_enabled task.assigned task.created task.deleted
task.moved task.updated team_dashboard.exported upload.aborted upload.expired upload.rejected user.consent_recorded
user.gdpr_anonymized user.gdpr_exported user.updated version.client_visibility_changed version.download_access_changed
version.failed version.ready version.sent_to_client version.upload_completed video.asset_archived video.asset_deleted
video.asset_restored video.asset_unarchived video.uploaded video.version_deleted video.version_restored workflow_status.created
workspace.created workspace.grace_ended workspace.grace_read_only workspace.past_due workspace.payment_recorded
workspace.settings_updated workspace.setup_fee_recorded workspace.status_changed workspace.status_updated
workspace.storage_level_raised`.split(/\s+/);

describe("every action that is written", () => {
  it("has a sentence of its own", () => {
    const unnamed = WRITTEN.filter((action) => /^recorded “|^made a change/.test(auditDid(action, "workspace")));
    expect(unnamed).toEqual([]);
  });

  it("says the sample data was set up, and names no thing after it", async () => {
    const nothing = { name: null, projectId: null, projectName: null, deliverableId: null, versionId: null };
    const [row] = await rows(entry({ id: "1", action: "seed.completed", actor: { kind: "system", id: "seed", name: null }, target: { type: "workspace", id: "w1", ...nothing } }));
    expect(row!.textContent).toMatch(/^Codec Studio set up the sample data(?! something)/);
  });
});
