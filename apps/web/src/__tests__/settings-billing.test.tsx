/** B7e: the Settings list by role, the storage meter and the states that take paying away. */
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltips } from "./render";
import BillingPage from "@/app/billing/page";
import { BillingReceiptPage } from "@/components/settings/billing-receipt";
import { BillingSettings } from "@/components/settings/billing-settings";
import { SettingsPanes } from "@/components/settings/settings-panes";
import { ApiClientError } from "@/lib/api-client";

const mocks = vi.hoisted(() => ({
  redirect: vi.fn(),
  session: { actions: [] as string[] },
  getCurrentWorkspace: vi.fn(),
  getWorkspaceBilling: vi.fn(),
  listBillingInvoices: vi.fn(),
  purchaseStorage: vi.fn(),
  getBillingInvoice: vi.fn(),
  getBillingReceipt: vi.fn(),
  checkoutInvoice: vi.fn(),
  updateBillingProfile: vi.fn(),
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
    profile: { legalName: "", address: "", country: "", taxNumber: "", rowVersion: 0 },
    nextInvoiceDate: null,
    providers: [],
  });
const billingWith = async (over: object) => {
  billing();
  mocks.getWorkspaceBilling.mockResolvedValue({ ...(await mocks.getWorkspaceBilling()), ...over });
};
const invoice = (over: object = {}) => ({
  id: "i1",
  provider: "manual",
  status: "open",
  amountCents: 9900,
  currency: "USD",
  dueAt: "2027-01-12T00:00:00.000Z",
  number: "INV-000001",
  kind: "plan",
  periodStart: "2027-01-05",
  periodEnd: "2027-02-04",
  ...over,
});
const listed = (...invoices: object[]) => mocks.listBillingInvoices.mockResolvedValue({ invoices, nextCursor: null });
const detail = (over: object = {}) =>
  mocks.getBillingInvoice.mockResolvedValue({
    invoice: invoice(),
    lines: [{ kind: "plan", description: "starter plan", quantity: 1, amountCents: 9900 }],
    lastPayment: null,
    receiptNumber: null,
    ...over,
  });

/** A page that renders is one that says nothing to `console.error`. */
let errors: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  errors = vi.spyOn(console, "error");
  detail();
  window.history.replaceState(null, "", "/settings/billing");
  workspace("active");
  billing();
  mocks.listBillingInvoices.mockResolvedValue({ invoices: [], nextCursor: null });
});
afterEach(() => {
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
  vi.useRealTimers();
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
  it("prints a receipt from the copy made at payment", async () => {
    mocks.getBillingReceipt.mockResolvedValue({
      receipt: { number: "RCT-000001", issuedAt: "2027-01-06T00:00:00.000Z", seller: { name: "Codec Studio" }, buyer: { name: "Starship Pvt Ltd", address: "1 Road", country: "IN", taxNumber: "" } },
      invoice: invoice({ status: "paid" }),
      lines: [{ description: "starter plan", amountCents: 9900 }],
    });
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    renderWithTooltips(<BillingReceiptPage invoiceId="i1" />);
    expect(await screen.findByRole("heading", { name: "Receipt RCT-000001" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Print" }));
    expect(print).toHaveBeenCalled();
    print.mockRestore();
  });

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

  it.each(["active", "past_due", "read_only"])("says how to pay while %s and no provider takes the currency", async (status) => {
    workspace(status, status === "read_only" ? "overdue" : null);
    billing({ status });
    listed(invoice());
    renderWithTooltips(<BillingSettings />);
    expect(await screen.findByText("Online payment is not set up yet. Contact support to pay an invoice.")).toBeDefined();
    expect(screen.queryAllByRole("button", { name: /pay/i })).toHaveLength(0);
  });

  it("has one Pay button for the invoice due first, and opens its page once", async () => {
    await billingWith({ providers: ["stripe"] });
    listed(invoice({ id: "i2", number: "INV-000002", dueAt: "2027-03-01T00:00:00.000Z" }), invoice());
    mocks.checkoutInvoice.mockReturnValue(new Promise(() => {}));
    renderWithTooltips(<BillingSettings />);
    const pay = await screen.findByRole("button", { name: "Pay with Stripe" });
    act(() => {
      pay.click();
      pay.click();
    });
    await waitFor(() => expect(mocks.checkoutInvoice).toHaveBeenCalled());
    expect(mocks.checkoutInvoice).toHaveBeenCalledTimes(1);
    expect(mocks.checkoutInvoice).toHaveBeenCalledWith("i1", "stripe", expect.any(String));
    expect(screen.getAllByRole("button", { name: /^pay with/i })).toHaveLength(1);
  });

  it("gives the Pay button to an invoice that can lock the workspace before an optional one due sooner", async () => {
    await billingWith({ providers: ["stripe"] });
    listed(
      invoice({ id: "storage", kind: "storage", storageGb: 3, dueAt: "2027-01-01T00:00:00.000Z" }),
      invoice({ id: "setup", kind: "setup", dueAt: "2027-01-02T00:00:00.000Z" }),
      invoice({ id: "plan-late", number: "INV-000003", dueAt: "2027-03-01T00:00:00.000Z" }),
      invoice({ id: "plan-soon", number: "INV-000002", dueAt: "2027-02-01T00:00:00.000Z" }),
    );
    mocks.checkoutInvoice.mockReturnValue(new Promise(() => {}));
    renderWithTooltips(<BillingSettings />);
    const pay = await screen.findByRole("button", { name: "Pay with Stripe" });
    act(() => pay.click());
    await waitFor(() => expect(mocks.checkoutInvoice).toHaveBeenCalled());
    expect(mocks.checkoutInvoice).toHaveBeenCalledWith("plan-soon", "stripe", expect.any(String));
  });

  it("says when the payment page could not be opened, and keeps the button", async () => {
    await billingWith({ providers: ["razorpay"] });
    listed(invoice());
    mocks.checkoutInvoice.mockRejectedValue(new ApiClientError(503, "PAYMENT_PROVIDER_UNAVAILABLE", "raw"));
    renderWithTooltips(<BillingSettings />);
    fireEvent.click(await screen.findByRole("button", { name: "Pay with Razorpay" }));
    expect((await screen.findByRole("alert")).textContent).toBe("The payment page couldn't be opened. Try again.");
    expect(screen.getByRole("button", { name: "Pay with Razorpay" })).toBeDefined();
  });

  it("back from the payment page it waits, never says Paid, and after a minute says it may take longer", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    window.history.replaceState(null, "", "/settings/billing?returned=i1");
    await billingWith({ providers: ["stripe"] });
    listed(invoice());
    renderWithTooltips(<BillingSettings />);
    expect(await screen.findByText("We are confirming your payment.")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Pay with Stripe" }));
    expect(mocks.checkoutInvoice).not.toHaveBeenCalled();
    const reads = mocks.listBillingInvoices.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(61_000));
    expect(mocks.listBillingInvoices.mock.calls.length).toBeGreaterThan(reads);
    expect(screen.getByText("Still confirming. Check back shortly, or contact support and quote INV-000001.")).toBeDefined();
    expect(screen.queryByText(/^Paid/)).toBeNull();
  });

  it("can be tried again when a minute passes and the server has seen no payment", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    window.history.replaceState(null, "", "/settings/billing?returned=i1");
    await billingWith({ providers: ["stripe"] });
    listed(invoice());
    mocks.checkoutInvoice.mockReturnValue(new Promise(() => {}));
    renderWithTooltips(<BillingSettings />);
    await screen.findByText("We are confirming your payment.");
    await act(() => vi.advanceTimersByTimeAsync(61_000));
    fireEvent.click(screen.getByRole("button", { name: "Pay with Stripe" }));
    await waitFor(() => expect(mocks.checkoutInvoice).toHaveBeenCalledWith("i1", "stripe", expect.any(String)));
  });

  it("an invoice being confirmed does not stop another being paid", async () => {
    await billingWith({ providers: ["stripe"] });
    listed(
      invoice({ isConfirming: true }),
      invoice({ id: "i2", number: "INV-000002", dueAt: "2027-03-01T00:00:00.000Z" }),
      invoice({ id: "i3", number: "INV-000003", kind: "storage", storageGb: 3 }),
    );
    mocks.checkoutInvoice.mockReturnValue(new Promise(() => {}));
    renderWithTooltips(<BillingSettings />);
    // The card goes to the next one that can be paid.
    const top = await screen.findByRole("button", { name: "Pay with Stripe" });
    expect(top.getAttribute("aria-disabled")).not.toBe("true");
    const stuck = screen.getByRole("button", { name: "Confirming… INV-000001" });
    expect(stuck.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(stuck);
    expect(mocks.checkoutInvoice).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Pay INV-000002" }).getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Pay INV-000003" }));
    await waitFor(() => expect(mocks.checkoutInvoice).toHaveBeenCalledWith("i3", "stripe", expect.any(String)));
  });

  it("back from paying one invoice, still says it is being confirmed while the card offers another", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    window.history.replaceState(null, "", "/settings/billing?returned=i1");
    await billingWith({ providers: ["stripe"] });
    listed(invoice({ isConfirming: true }), invoice({ id: "i2", number: "INV-000002", dueAt: "2027-03-01T00:00:00.000Z" }));
    mocks.checkoutInvoice.mockReturnValue(new Promise(() => {}));
    renderWithTooltips(<BillingSettings />);
    expect(await screen.findByText("We are confirming your payment for INV-000001.")).toBeDefined();
    await act(() => vi.advanceTimersByTimeAsync(61_000));
    expect(screen.getByText("Still confirming. Check back shortly, or contact support and quote INV-000001.")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Pay with Stripe" }));
    await waitFor(() => expect(mocks.checkoutInvoice).toHaveBeenCalledWith("i2", "stripe", expect.any(String)));
  });

  it("says which invoice is being confirmed when the card has moved past it", async () => {
    await billingWith({ providers: ["stripe"] });
    listed(invoice({ isConfirming: true }), invoice({ id: "i2", number: "INV-000002", dueAt: "2027-03-01T00:00:00.000Z" }));
    renderWithTooltips(<BillingSettings />);
    expect(await screen.findByText("We are confirming your payment for INV-000001. If this stays, contact support and quote INV-000001.")).toBeDefined();
  });

  it("gives every row the same fixed place for its button, filled or not, so amounts line up", async () => {
    await billingWith({ providers: ["stripe"] });
    listed(
      invoice({ isConfirming: true }),
      invoice({ id: "i2", number: "INV-000002" }),
      invoice({ id: "i0", number: "INV-000000", status: "paid", paidAt: "2027-01-01T00:00:00.000Z" }),
    );
    renderWithTooltips(<BillingSettings />);
    await screen.findByRole("button", { name: "Pay INV-000002" });
    const slots = [...document.querySelectorAll('[data-slot="invoice-action"]')];
    expect(slots.map((slot) => slot.textContent)).toEqual(["Confirming…", "Pay", ""]);
    expect(slots.every((slot) => slot.classList.contains("sm:w-32") && slot.classList.contains("shrink-0"))).toBe(true);
    // The status before it has one width too: its words differ in length.
    const statuses = [...document.querySelectorAll('[data-slot="invoice-status"]')];
    expect(statuses.map((status) => status.classList.contains("sm:w-24"))).toEqual([true, true, true]);
  });

  it("keeps a lone invoice being confirmed on the card, with what to quote", async () => {
    await billingWith({ providers: ["stripe"] });
    detail({ lastPayment: "confirming" });
    listed(invoice({ isConfirming: true }), invoice({ id: "i0", number: "INV-000000", status: "paid", paidAt: "2027-01-01T00:00:00.000Z" }));
    renderWithTooltips(<BillingSettings />);
    expect(await screen.findByText("We are confirming your payment. If this stays, contact support and quote INV-000001.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Pay with Stripe" }).getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByRole("button", { name: /INV-000000$/ })).toBeNull();
  });

  it.each([
    ["failed", "The last payment didn't go through."],
    ["duplicate", "We received this payment twice. We will contact you."],
  ])("says a %s payment in words", async (lastPayment, words) => {
    await billingWith({ providers: ["stripe"] });
    detail({ lastPayment });
    listed(invoice());
    renderWithTooltips(<BillingSettings />);
    expect(await screen.findByText(words)).toBeDefined();
  });

  it("opens an invoice to its lines and its receipt", async () => {
    detail({ receiptNumber: "RCT-000001" });
    listed(invoice({ status: "paid", paidAt: "2027-01-06T00:00:00.000Z", paymentMethod: "provider" }));
    renderWithTooltips(<BillingSettings />);
    const row = await screen.findByRole("button", { name: /INV-000001/ });
    expect(row.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(row);
    expect(await screen.findByText("starter plan")).toBeDefined();
    expect(link("Receipt RCT-000001")?.getAttribute("href")).toBe("/settings/billing/receipts/i1");
  });

  it("with no invoice yet, says when the first one comes", async () => {
    await billingWith({ nextInvoiceDate: "2027-01-05" });
    renderWithTooltips(<BillingSettings />);
    expect(await screen.findByText("No invoices yet. The first one is made on 5 Jan 2027.")).toBeDefined();
  });

  it("saves the owner's details against the version it read", async () => {
    mocks.updateBillingProfile.mockResolvedValue({ profile: {} });
    renderWithTooltips(<BillingSettings />);
    fireEvent.change(await screen.findByLabelText("Legal name"), { target: { value: "Starship Pvt Ltd" } });
    fireEvent.change(screen.getByLabelText("Country code"), { target: { value: "india" } });
    expect(screen.getByText("Use the two letter country code.")).toBeDefined();
    fireEvent.change(screen.getByLabelText("Country code"), { target: { value: "IN" } });
    fireEvent.click(screen.getByRole("button", { name: "Save details" }));
    await waitFor(() =>
      expect(mocks.updateBillingProfile).toHaveBeenCalledWith({ legalName: "Starship Pvt Ltd", address: "", country: "IN", taxNumber: "", expectedRowVersion: 0 }),
    );
  });

  it("says what went wrong when billing cannot be read, with a way to try again", async () => {
    mocks.getWorkspaceBilling.mockRejectedValue(new Error("boom"));
    renderWithTooltips(<BillingSettings />);
    expect((await screen.findByRole("alert")).textContent).toContain("Billing could not be loaded.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeDefined();
  });

  it("stands in the shared page frame", async () => {
    const { container } = renderWithTooltips(<BillingSettings />);
    await screen.findByRole("meter");
    expect(container.querySelector('[data-frame="dashboard"]')).not.toBeNull();
    expect(container.innerHTML).not.toContain("max-w-2xl");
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
    expect(await screen.findByText("Your plan has no price yet. We will contact you.")).toBeDefined();
  });
});
