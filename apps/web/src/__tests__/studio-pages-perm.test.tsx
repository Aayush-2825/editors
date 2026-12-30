/** Payouts, billing, notification settings and the shell render from `_perm` (Invariant 11). */
import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { BillingSettings as BillingPage } from "@/components/settings/billing-settings";
import { PayoutsWorkspaceClient } from "@/components/payouts/payouts-workspace-client";
import { NotificationSettingsClient } from "@/components/settings/notification-settings-client";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  getCurrentWorkspace: vi.fn(),
  getPayoutSummary: vi.fn(),
  updatePayoutSettings: vi.fn(),
  createLedgerAdjustment: vi.fn(),
  upsertCompensationProfile: vi.fn(),
  reviewPayoutRequest: vi.fn(),
  getWorkspaceBilling: vi.fn(),
  listBillingInvoices: vi.fn(),
  getMe: vi.fn(),
  getNotificationPreferences: vi.fn(),
}));

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks } };
});
vi.mock("@/lib/auth-client", () => ({ hasActiveSession: () => Promise.resolve(true), authClient: {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/" }));
vi.mock("@/components/studio/app-studio-frame", () => ({
  AppStudioFrame: ({ headerActions, children }: { headerActions?: React.ReactNode; children: React.ReactNode }) => (
    <div>
      {headerActions}
      {children}
    </div>
  ),
}));

type Perm = { actions: string[]; denied?: Record<string, string> };

const button = (name: string | RegExp) => screen.queryByRole("button", { name }) as HTMLButtonElement | null;

const EDITOR = {
  userId: "u2",
  name: "Sam",
  currency: "USD",
  owedNowCents: 0,
  approvedThisMonthCents: 0,
  totalTipsCents: 0,
  rateCents: 0,
  rateMode: "per_deliverable",
};

function payouts(page: Perm, row: Perm, status = "pending") {
  mocks.getCurrentWorkspace.mockResolvedValue({
    workspace: { name: "Starship Studio", status: "active" },
    // A role the page must not read: only `_perm` decides.
    actor: { userId: "u1", role: "agency_owner", name: "Maya", email: "maya@starship.test" },
  });
  mocks.getPayoutSummary.mockResolvedValue({
    payoutsEnabled: false,
    editors: [EDITOR],
    ledgerEntries: [],
    requests: [
      {
        id: "r1",
        rowVersion: 0,
        editorName: "Priya",
        amountCents: 100,
        currency: "USD",
        payoutMethod: "Wise",
        payoutDetails: "handle",
        status,
        externalReference: null,
        _perm: row,
      },
    ],
    _perm: page,
  });
  renderWithTooltips(<PayoutsWorkspaceClient />);
  return screen.findByText(/Priya/);
}

const OWNER_CONTROLS = ["Enable Auto-Accrual", "Send Tip", "Save Rate", "Approve", "Reject"];

describe("payouts page", () => {
  beforeEach(() => vi.clearAllMocks());

  it("offers nothing the server did not allow", async () => {
    await payouts({ actions: ["view_payouts"] }, { actions: ["view"] });
    for (const name of [...OWNER_CONTROLS, "Submit Payout Request"]) expect([name, button(name)]).toEqual([name, null]);
  });

  it("offers what it did", async () => {
    await payouts(
      { actions: ["view_payouts", "manage_payouts", "request_payout"] },
      { actions: ["view", "payout_settle", "payout_reject"] },
    );
    for (const name of [...OWNER_CONTROLS, "Submit Payout Request"]) {
      expect([name, button(name)?.getAttribute("aria-disabled")]).toEqual([name, null]);
    }
  });

  it("shows what only the read-only lock stops as disabled", async () => {
    await payouts(
      { actions: ["view_payouts"], denied: { manage_payouts: "read_only" } },
      { actions: ["view"], denied: { payout_settle: "read_only", payout_reject: "read_only" } },
    );
    for (const name of OWNER_CONTROLS) {
      expect([name, button(name)?.getAttribute("aria-disabled")]).toEqual([name, "true"]);
      fireEvent.click(button(name)!);
    }
    // Filled in, so that only the lock can stop it.
    for (const label of ["Tip Amount (USD)", "Rate (USD)"]) fireEvent.change(screen.getByLabelText(label), { target: { value: "5" } });
    fireEvent.change(screen.getByLabelText("Reason / Shoutout"), { target: { value: "Thanks" } });
    for (const name of ["Send Tip", "Save Rate"]) fireEvent.click(button(name)!);
    for (const send of [mocks.updatePayoutSettings, mocks.createLedgerAdjustment, mocks.upsertCompensationProfile, mocks.reviewPayoutRequest]) {
      expect(send).not.toHaveBeenCalled();
    }
  });

  it("has one main action, and no box around a form", async () => {
    await payouts(
      { actions: ["view_payouts", "manage_payouts", "request_payout"] },
      { actions: ["view", "payout_settle", "payout_reject"] },
    );
    const main = screen.getAllByRole("button").filter((el) => el.className.split(" ").includes("bg-accent-bg"));
    expect(main.map((el) => el.textContent)).toEqual(["Submit Payout Request"]);
    expect(document.body.innerHTML).not.toMatch(/\brounded-(?!control|full)|\bbg-card\b|\bshadow-/);
  });
});

describe("billing page", () => {
  beforeEach(() => vi.clearAllMocks());

  const billing = (actions: string[]) => {
    mocks.getCurrentWorkspace.mockResolvedValue({ workspace: { name: "Starship Studio", status: "active" }, _perm: { actions } });
    mocks.listBillingInvoices.mockResolvedValue({ invoices: [], nextCursor: null });
    mocks.getWorkspaceBilling.mockResolvedValue({
      planConfig: { tierName: "standard", storageQuotaBytes: 1e9, burstPercent: 10, overageEnabled: false, priceCents: 5000, storagePricePerGbCents: 10 },
      workspaceStatus: "active",
      billedBytes: 0,
      previewBytes: 0,
      quotaState: { percentUsed: 0, level: "ok" },
      snapshots: [],
      invoices: [],
      profile: { legalName: "", address: "", country: "", taxNumber: "", rowVersion: 0 },
      nextInvoiceDate: null,
      providers: [],
      _perm: { actions },
    });
    renderWithTooltips(<BillingPage />);
    return screen.findByText(/Invoices/);
  };

  it("hides buying storage without the action", async () => {
    await billing(["view_billing"]);
    expect(button("Add storage")).toBeNull();
  });

  it("shows them with the actions", async () => {
    await billing(["view_billing", "billing_pay", "billing_purchase_storage"]);
    expect(button("Add storage")).not.toBeNull();
    for (const name of ["Pay with Stripe", "Pay with Razorpay"]) expect(button(name)).toBeNull();
  });

  it("asks for no amount and no storage number for someone who may not see them", async () => {
    mocks.getCurrentWorkspace.mockResolvedValue({ workspace: { name: "Starship Studio", status: "active" }, _perm: { actions: ["view", "view_team"] } });
    renderWithTooltips(<BillingPage />);
    expect(await screen.findByText("Only the agency owner can see billing and storage.")).toBeDefined();
    expect(mocks.getWorkspaceBilling).not.toHaveBeenCalled();
    expect(mocks.listBillingInvoices).not.toHaveBeenCalled();
  });
});

describe("notification settings", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    [[], true],
    [["manage_notifications"], false],
  ])("with actions %j the switches are disabled: %s", async (actions, disabled) => {
    mocks.getMe.mockResolvedValue({ user: { name: "Maya", email: "maya@starship.test" }, memberships: [] });
    mocks.getNotificationPreferences.mockResolvedValue({
      preferences: { emailApprovals: true, emailMentions: true, emailDailyDigest: true },
      _perm: { actions },
    });
    render(<NotificationSettingsClient initialMode="tenant" initialTenantSlug="studio-a" />);
    await vi.waitFor(() => expect(screen.getAllByRole("switch")).toHaveLength(3));
    await vi.waitFor(() =>
      expect(screen.getAllByRole("switch").map((el) => (el as HTMLButtonElement).disabled)).toEqual([
        disabled,
        disabled,
        disabled,
      ]),
    );
  });
});
