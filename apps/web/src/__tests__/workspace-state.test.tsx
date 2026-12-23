/** B7f: what each role is told about a locked or overdue workspace, and how soon. */
import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltips } from "./render";
import { workspaceStateBanner } from "@/components/studio/workspace-state-banner";

const mocks = vi.hoisted(() => ({ getWorkspaceBilling: vi.fn() }));
vi.mock("@/lib/api-client", async (original) => ({
  ...(await original<typeof import("@/lib/api-client")>()),
  api: mocks,
}));

const show = (input: Parameters<typeof workspaceStateBanner>[0]) => renderWithTooltips(<>{workspaceStateBanner(input)}</>);
const said = () => screen.queryByRole("status")?.textContent ?? "";

beforeEach(() => {
  mocks.getWorkspaceBilling.mockResolvedValue({
    invoices: [
      { status: "overdue", dueAt: "2026-12-01T12:00:00.000Z", graceUntil: null },
      { status: "open", dueAt: "2026-11-01T12:00:00.000Z", graceUntil: null, storageGb: 100 },
    ],
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("workspace state banner", () => {
  it("tells the owner why and sends them to Billing", () => {
    show({ status: "read_only", isOwner: true, lockSource: "overdue" });
    expect(said()).toContain("until the unpaid invoice is settled");
    expect(screen.getByRole("link", { name: "Go to Billing" }).getAttribute("href")).toBe("/settings/billing");
  });

  it("says a lock by support is one", () => {
    show({ status: "read_only", isOwner: true, lockSource: "admin" });
    expect(said()).toContain("locked by support");
  });

  it("tells everyone else whom to ask, and nothing about money", () => {
    show({ status: "read_only", isOwner: false });
    expect(said()).toBe("This workspace is read-only. Contact your workspace owner.");
    expect(screen.queryByRole("link")).toBeNull();
    expect(mocks.getWorkspaceBilling).not.toHaveBeenCalled();
  });

  it("gives the owner the lock date of the oldest unpaid plan invoice, seven days after it was due", async () => {
    show({ status: "past_due", isOwner: true });
    const locks = new Date("2026-12-08T12:00:00.000Z").toLocaleDateString(undefined, {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
    await waitFor(() => expect(said()).toContain(locks));
  });

  it("shows nobody else anything while a payment is only overdue", () => {
    show({ status: "past_due", isOwner: false });
    expect(screen.queryByRole("status")).toBeNull();
    expect(mocks.getWorkspaceBilling).not.toHaveBeenCalled();
  });
});
