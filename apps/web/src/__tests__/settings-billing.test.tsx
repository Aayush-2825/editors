/** B7e: the Settings list by role, the storage meter and the states that take paying away. */
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltips } from "./render";
import BillingPage from "@/app/billing/page";
import { BillingSettings } from "@/components/settings/billing-settings";
import { SettingsPanes } from "@/components/settings/settings-panes";

const mocks = vi.hoisted(() => ({
  redirect: vi.fn(),
  session: { actions: [] as string[] },
  getCurrentWorkspace: vi.fn(),
  getWorkspaceBilling: vi.fn(),
  listBillingInvoices: vi.fn(),
  purchaseStorage: vi.fn(),
}));

vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/api-client", async (original) => ({
  ...(await original<typeof import("@/lib/api-client")>()),
  api: mocks,
}));
vi.mock("@/components/providers", () => ({
  useWorkspaceSession: () => ({ currentWorkspace: { _perm: { actions: mocks.session.actions } } }),
}));
vi.mock("@/components/studio/app-studio-frame", () => ({
  AppStudioFrame: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const workspace = (status: string, lockSource: string | null = null) =>
  mocks.getCurrentWorkspace.mockResolvedValue({
    workspace: { name: "Starship Studio", status, lockSource },
    _perm: { actions: ["view_billing"] },
  });

const billing = ({ percent = 10, status = "active", priceCents = 5000 as number | undefined } = {}) =>
  mocks.getWorkspaceBilling.mockResolvedValue({
    _perm: { actions: ["billing_pay", "billing_purchase_storage"] },
    planConfig: { tierName: "starter", storageQuotaBytes: 100e9, burstPercent: 10, overageEnabled: false, priceCents, storagePricePerGbCents: 10 },
    workspaceStatus: status,
    billedBytes: percent * 1e9,
    previewBytes: 0,
    quotaState: { percentUsed: percent, level: "ok", uploadsBlocked: false },
    snapshots: [],
    invoices: [],
  });

beforeEach(() => {
  workspace("active");
  billing();
  mocks.listBillingInvoices.mockResolvedValue({ invoices: [], nextCursor: null });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const link = (name: string) => screen.queryByRole("link", { name });

describe("settings list", () => {
  it("has Billing and storage for whoever may see billing", () => {
    mocks.session.actions = ["view", "view_billing"];
    renderWithTooltips(<SettingsPanes current="security" />);
    expect(link("Security")?.getAttribute("aria-current")).toBe("page");
    expect(link("Billing and storage")?.getAttribute("href")).toBe("/settings/billing");
  });

  it("does not have it for anyone else", () => {
    mocks.session.actions = ["view", "view_team"];
    renderWithTooltips(<SettingsPanes current="security" />);
    expect(link("Notifications")).not.toBeNull();
    expect(link("Billing and storage")).toBeNull();
  });

  it("keeps clear of what stands above it, such as the read-only banner", () => {
    const { container } = renderWithTooltips(<SettingsPanes current="security" />);
    expect((container.firstElementChild as HTMLElement).classList).toContain("pt-4");
  });
});

describe("billing pane", () => {
  it("sends the old address to the pane", () => {
    BillingPage();
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/billing");
  });

  it.each([
    [79, "bg-status-info"],
    [80, "bg-status-attention"],
    [95, "bg-status-urgent"],
    [100, "bg-status-urgent"],
  ])("at %i%% the meter is %s and says so in words", async (percent, colour) => {
    billing({ percent });
    renderWithTooltips(<BillingSettings />);
    const meter = await screen.findByRole("meter", { name: "Storage used" });
    expect(meter.firstElementChild?.className).toContain(colour);
    expect(meter.getAttribute("aria-valuetext")).toBe(`${percent}%`);
    expect(screen.getByText(new RegExp(`· ${percent}% used`))).toBeDefined();
    expect(screen.queryByText(`Storage is ${percent}% full.`) !== null).toBe(percent >= 85);
  });

  it("says a lock by support is one", async () => {
    workspace("read_only", "admin");
    billing({ status: "read_only" });
    renderWithTooltips(<BillingSettings />);
    expect(await screen.findByText(/^Locked by support/)).toBeDefined();
  });

  // The providers are stand-ins: a press would make one more plan invoice nobody can pay, and that locks.
  it.each(["active", "past_due", "read_only"])("has no Pay button while %s, and says how to pay what is owed", async (status) => {
    workspace(status, status === "read_only" ? "overdue" : null);
    billing({ status });
    mocks.listBillingInvoices.mockResolvedValue({
      invoices: [{ id: "i1", provider: "manual", status: "open", amountCents: 9900, currency: "USD", dueAt: "2027-01-01T00:00:00.000Z" }],
      nextCursor: null,
    });
    renderWithTooltips(<BillingSettings />);
    expect(await screen.findByText("Online payment is not set up yet. Contact support to pay an invoice.")).toBeDefined();
    expect(screen.queryAllByRole("button", { name: /pay/i })).toHaveLength(0);
  });

  it("orders storage once however fast it is pressed", async () => {
    mocks.purchaseStorage.mockReturnValue(new Promise(() => {}));
    renderWithTooltips(<BillingSettings />);
    const add = await screen.findByRole("button", { name: "Add storage" });
    // Both presses in one batch: nothing has been drawn again between them.
    act(() => {
      add.click();
      add.click();
    });
    await waitFor(() => expect(mocks.purchaseStorage).toHaveBeenCalled());
    fireEvent.click(add);
    expect(mocks.purchaseStorage).toHaveBeenCalledTimes(1);
  });

  it("opens no page after ordering storage", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    mocks.purchaseStorage.mockResolvedValue({ checkoutUrl: "http://starship.localhost/billing" });
    renderWithTooltips(<BillingSettings />);
    fireEvent.click(await screen.findByRole("button", { name: "Add storage" }));
    await waitFor(() => expect(mocks.purchaseStorage).toHaveBeenCalledTimes(1));
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it("says why a plan without a price has nothing to pay", async () => {
    billing({ priceCents: undefined });
    mocks.getWorkspaceBilling.mockResolvedValue({
      ...(await mocks.getWorkspaceBilling()),
      planConfig: { tierName: "starter", storageQuotaBytes: 100e9, burstPercent: 10, overageEnabled: false },
    });
    renderWithTooltips(<BillingSettings />);
    expect(await screen.findByText("Your plan has no price yet. Contact support.")).toBeDefined();
  });
});
