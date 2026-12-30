/** What each of the seven payout actions sends, and when it sends nothing. */
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { PayoutsWorkspaceClient } from "@/components/payouts/payouts-workspace-client";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  getCurrentWorkspace: vi.fn(),
  getPayoutSummary: vi.fn(),
  updatePayoutSettings: vi.fn(),
  createPayoutRequest: vi.fn(),
  createLedgerAdjustment: vi.fn(),
  upsertCompensationProfile: vi.fn(),
  reviewPayoutRequest: vi.fn(),
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks } };
});
vi.mock("@/components/studio/app-studio-frame", () => ({
  AppStudioFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const editor = (userId: string, name: string) => ({
  userId,
  name,
  currency: "USD",
  owedNowCents: 0,
  approvedThisMonthCents: 0,
  totalTipsCents: 0,
  rateCents: 0,
  rateMode: "per_deliverable",
});
const SENDS = [
  mocks.updatePayoutSettings,
  mocks.createPayoutRequest,
  mocks.createLedgerAdjustment,
  mocks.upsertCompensationProfile,
  mocks.reviewPayoutRequest,
];

async function open(status: "pending" | "approved" = "pending", payoutsEnabled = false) {
  mocks.getCurrentWorkspace.mockResolvedValue({
    workspace: { name: "Starship Studio", status: "active" },
    actor: { userId: "u1", role: "agency_owner", name: "Maya", email: "maya@starship.test" },
  });
  mocks.getPayoutSummary.mockResolvedValue({
    payoutsEnabled,
    editors: [editor("u2", "Sam"), editor("u3", "Noor")],
    ledgerEntries: [],
    requests: [
      {
        id: "r1",
        rowVersion: 4,
        editorName: "Priya",
        amountCents: 100,
        currency: "USD",
        payoutMethod: "Wise",
        payoutDetails: "handle",
        status,
        externalReference: null,
        _perm: { actions: ["view", "payout_settle", "payout_reject"] },
      },
    ],
    _perm: { actions: ["view_payouts", "manage_payouts", "request_payout"] },
  });
  renderWithTooltips(<PayoutsWorkspaceClient />);
  await screen.findByText(/Priya/);
}

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const fill = (label: string, value: string, at = 0) =>
  fireEvent.change(screen.getAllByLabelText(label)[at]!, { target: { value } });
/** Past the browser's own checks, which jsdom has and a script or an old browser may not. */
const submit = (name: string) => fireEvent.submit(screen.getByRole("button", { name }).closest("form")!);
const settle = () => act(async () => void (await Promise.resolve()));

beforeEach(() => {
  vi.clearAllMocks();
  for (const send of SENDS) send.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const fillRequest = () => {
  fill("Amount (USD)", "150.55");
  fill("Method", "UPI");
  fill("Payout handle / account", "  sam@upi ");
  fill("Note (optional)", " December ");
};
const fillTip = () => {
  fill("Editor", "u3", 0);
  fill("Tip Amount (USD)", "25");
  fill("Reason / Shoutout", " Fast work ");
};
const fillRate = () => {
  fill("Editor", "u3", 1);
  fill("Rate Mode", "hourly");
  fill("Rate (USD)", "75.5");
};

describe("nothing yet", () => {
  it("draws the wallet once, and says the ledger is empty in words", async () => {
    mocks.getCurrentWorkspace.mockResolvedValue({
      workspace: { name: "Starship Studio", status: "active" },
      actor: { userId: "u1", role: "agency_owner", name: "Maya", email: "maya@starship.test" },
    });
    mocks.getPayoutSummary.mockResolvedValue({
      payoutsEnabled: false,
      editors: [editor("u2", "Sam")],
      ledgerEntries: [],
      requests: [],
      _perm: { actions: ["view_payouts", "manage_payouts"] },
    });
    renderWithTooltips(<PayoutsWorkspaceClient />);
    await screen.findByText("No payout requests submitted yet.");
    expect(screen.getByText("No earnings or tips recorded yet.")).toBeTruthy();
    expect(document.querySelectorAll('[data-art="empty-invoices"]')).toHaveLength(1);
  });
});

describe("what each action sends", () => {
  it.each([
    [false, "Enable Auto-Accrual", true],
    [true, "Auto-Accrual: Enabled", false],
  ])("auto-accrual, from %s", async (enabled, name, next) => {
    await open("pending", enabled);
    press(name);
    await waitFor(() => expect(mocks.updatePayoutSettings.mock.calls).toEqual([[next]]));
  });

  it("a request for a payout", async () => {
    await open();
    fillRequest();
    press("Submit Payout Request");
    await waitFor(() =>
      expect(mocks.createPayoutRequest.mock.calls).toEqual([
        [{ amountCents: 15055, payoutMethod: "UPI", payoutDetails: "sam@upi", note: "December" }],
      ]),
    );
  });

  it("a tip", async () => {
    await open();
    fillTip();
    press("Send Tip");
    await waitFor(() =>
      expect(mocks.createLedgerAdjustment.mock.calls).toEqual([
        [{ editorUserId: "u3", entryType: "tip", amountCents: 2500, currency: "USD", note: "Fast work" }],
      ]),
    );
  });

  it("a rate", async () => {
    await open();
    const modes = [...(screen.getByLabelText("Rate Mode") as HTMLSelectElement).options].map(({ value }) => value);
    fillRate();
    fill("Rate Mode", modes.at(-1)!);
    press("Save Rate");
    await waitFor(() =>
      expect(mocks.upsertCompensationProfile.mock.calls).toEqual([["u3", { rateMode: modes.at(-1), rateCents: 7550, currency: "USD" }]]),
    );
  });

  it.each([
    ["Approve", "approved"],
    ["Reject", "rejected"],
  ])("%s", async (name, status) => {
    const prompt = vi.fn();
    vi.stubGlobal("prompt", prompt);
    await open();
    press(name);
    await waitFor(() => expect(mocks.reviewPayoutRequest.mock.calls).toEqual([["r1", { status, expectedRowVersion: 4 }]]));
    expect(prompt).not.toHaveBeenCalled();
  });

  it.each([
    [" WISE-1 ", { externalReference: "WISE-1" }],
    ["", {}],
    ["   ", {}],
  ])("Mark Paid with the reference %j", async (typed, reference) => {
    vi.stubGlobal("prompt", vi.fn(() => typed));
    await open("approved");
    press("Mark Paid");
    await waitFor(() =>
      expect(mocks.reviewPayoutRequest.mock.calls).toEqual([["r1", { status: "paid", expectedRowVersion: 4, ...reference }]]),
    );
  });
});

describe("what sends nothing", () => {
  it("Cancel on the reference of Mark Paid: the payout stays as it was", async () => {
    vi.stubGlobal("prompt", vi.fn(() => null));
    await open("approved");
    press("Mark Paid");
    await settle();
    expect(mocks.reviewPayoutRequest).not.toHaveBeenCalled();
    expect(screen.queryByText(/marked paid/i)).toBeNull();
    expect(mocks.getPayoutSummary).toHaveBeenCalledTimes(2);
    // And it can be pressed again.
    expect(screen.getByRole("button", { name: "Mark Paid" }).getAttribute("aria-disabled")).toBeNull();
  });

  it.each(["", "0", "-5"])("a request for %j dollars", async (amount) => {
    await open();
    fillRequest();
    fill("Amount (USD)", amount);
    submit("Submit Payout Request");
    await settle();
    expect(mocks.createPayoutRequest).not.toHaveBeenCalled();
  });

  it("a request without somewhere to pay it, which says so", async () => {
    await open();
    fillRequest();
    fill("Payout handle / account", "   ");
    submit("Submit Payout Request");
    expect(await screen.findByText("Enter the handle or account to pay.")).toBeTruthy();
    expect(mocks.createPayoutRequest).not.toHaveBeenCalled();
  });

  it.each(["", "0", "-5"])("a tip of %j dollars", async (amount) => {
    await open();
    fillTip();
    fill("Tip Amount (USD)", amount);
    submit("Send Tip");
    await settle();
    expect(mocks.createLedgerAdjustment).not.toHaveBeenCalled();
  });

  it("a tip without a reason, which says so", async () => {
    await open();
    fillTip();
    fill("Reason / Shoutout", "   ");
    submit("Send Tip");
    expect(await screen.findByText("Say what the tip is for.")).toBeTruthy();
    expect(mocks.createLedgerAdjustment).not.toHaveBeenCalled();
  });

  it.each(["", "-1"])("a rate of %j dollars", async (rate) => {
    await open();
    fillRate();
    fill("Rate (USD)", rate);
    submit("Save Rate");
    await settle();
    expect(mocks.upsertCompensationProfile).not.toHaveBeenCalled();
  });
});

describe("a second press while the first is on its way", () => {
  const never = () => new Promise(() => {});

  it.each([
    ["Enable Auto-Accrual", mocks.updatePayoutSettings, () => {}],
    ["Submit Payout Request", mocks.createPayoutRequest, fillRequest],
    ["Send Tip", mocks.createLedgerAdjustment, fillTip],
    ["Save Rate", mocks.upsertCompensationProfile, fillRate],
    ["Approve", mocks.reviewPayoutRequest, () => {}],
    ["Reject", mocks.reviewPayoutRequest, () => {}],
  ])("%s is sent once", async (name, send, prepare) => {
    send.mockImplementation(never);
    await open();
    prepare();
    const button = screen.getByRole("button", { name });
    fireEvent.click(button);
    fireEvent.click(button);
    await settle();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("Mark Paid is sent, and asked about, once", async () => {
    const prompt = vi.fn(() => "WISE-1");
    vi.stubGlobal("prompt", prompt);
    mocks.reviewPayoutRequest.mockImplementation(never);
    await open("approved");
    const button = screen.getByRole("button", { name: "Mark Paid" });
    fireEvent.click(button);
    fireEvent.click(button);
    await settle();
    expect(mocks.reviewPayoutRequest).toHaveBeenCalledTimes(1);
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it("a request being approved cannot be rejected meanwhile", async () => {
    mocks.reviewPayoutRequest.mockImplementation(never);
    await open();
    press("Approve");
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    await settle();
    expect(mocks.reviewPayoutRequest).toHaveBeenCalledTimes(1);
  });
});

describe("whose money the figures at the top are", () => {
  const show = async (userId: string) => {
    mocks.getCurrentWorkspace.mockResolvedValue({ workspace: { name: "Starship Studio", status: "active" }, actor: { userId, role: "agency_owner", name: "Maya", email: "maya@starship.test" } });
    mocks.getPayoutSummary.mockResolvedValue({
      payoutsEnabled: true,
      editors: [{ ...editor("u2", "Sam"), owedNowCents: 7700 }, editor("u1", "Maya")],
      ledgerEntries: [],
      requests: [{ id: "r1", rowVersion: 1, editorName: "Priya", amountCents: 85000, currency: "USD", payoutMethod: "bank_transfer", payoutDetails: "handle", status: "pending", externalReference: null, _perm: { actions: ["view"] } }],
      _perm: { actions: ["view_payouts", "manage_payouts"] },
    });
    renderWithTooltips(<PayoutsWorkspaceClient />);
    await screen.findByText(/Priya/);
  };

  it("are said to be the reader's own, above the team's requests", async () => {
    await show("u1");
    expect(screen.getByRole("heading", { name: "Your earnings" })).toBeTruthy();
    expect(screen.queryByText("$77.00")).toBeNull();
  });

  it("are never another person's, for a reader who has none", async () => {
    await show("u9");
    expect(screen.queryByText("Owed Now")).toBeNull();
    expect(screen.queryByText("$77.00")).toBeNull();
  });

  it("name a payout method in words", async () => {
    await show("u1");
    expect(screen.getByText(/via Bank transfer$/)).toBeTruthy();
    expect(screen.queryByText(/bank_transfer/)).toBeNull();
  });
});
