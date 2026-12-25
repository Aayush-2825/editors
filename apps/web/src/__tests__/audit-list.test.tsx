/** B8: every row says who and what, and nothing a workspace user may not read. */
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
    expect(unknown!.textContent).toContain("Codec Studio made a change to something");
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
