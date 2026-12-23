/** B7e: the Settings list by role, the storage meter and the states that take paying away. */
import { cleanup, screen } from "@testing-library/react";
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

  it("offers no way to pay out of a lock support made", async () => {
    workspace("read_only", "admin");
    billing({ status: "read_only" });
    renderWithTooltips(<BillingSettings />);
    expect(await screen.findByText(/^Locked by support/)).toBeDefined();
    expect(screen.queryByRole("button", { name: "Pay with Stripe" })).toBeNull();
  });

  it("offers paying for a lock over an unpaid invoice", async () => {
    workspace("read_only", "overdue");
    billing({ status: "read_only" });
    renderWithTooltips(<BillingSettings />);
    expect(await screen.findByRole("button", { name: "Pay with Stripe" })).toBeDefined();
  });

  it("has no Pay for a plan without a price, and says why", async () => {
    billing({ priceCents: undefined });
    mocks.getWorkspaceBilling.mockResolvedValue({
      ...(await mocks.getWorkspaceBilling()),
      planConfig: { tierName: "starter", storageQuotaBytes: 100e9, burstPercent: 10, overageEnabled: false },
    });
    renderWithTooltips(<BillingSettings />);
    expect(await screen.findByText("Your plan has no price yet. Contact support.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Pay with Stripe" })).toBeNull();
  });
});
