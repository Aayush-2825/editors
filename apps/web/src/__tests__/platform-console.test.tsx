/** The platform console (B7-PLAN §7.1, §8): money commands are confirmed by name and amount. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as React from "react";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PlatformConsole } from "@/components/platform/console";
import { ApiClientError } from "@/lib/api-client";
import { money, storageUsed, toCents } from "@/lib/money";
import { unnamed } from "./names";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  api: {
    getPlatformBilling: vi.fn(),
    getPlatformWorkspaceBilling: vi.fn(),
    listPlatformWorkspaces: vi.fn(),
    listAccessRequests: vi.fn(),
    updateWorkspaceStatus: vi.fn(),
    updateWorkspaceSettings: vi.fn(),
    createPlatformInvoice: vi.fn(),
    recordInvoicePayment: vi.fn(),
    voidPlatformInvoice: vi.fn(),
    extendInvoiceGrace: vi.fn(),
    resendOwnerInvitation: vi.fn(),
    updateAccessRequest: vi.fn(),
  },
  push: vi.fn(),
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks.api } };
});
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: mocks.push }) }));
const { api } = mocks;

const row = {
  id: "w1", name: "Acme Post", slug: "acme", status: "active", rowVersion: 4, setupFeeStatus: "pending", planName: "standard",
  storageQuotaBytes: 2e12, billedBytes: 1.4e12, quotaState: { percentUsed: 70, level: "ok", uploadsBlocked: false },
  amountDueCents: 12000, currency: "USD", amountsDue: [{ currency: "USD", amountCents: 12000 }], oldestDueAt: "2026-12-01T00:00:00Z",
  overdueInvoiceCount: 0, openInvoiceCount: 1, createdAt: "2026-01-01T00:00:00Z",
};
const invoice = (extra = {}) => ({
  id: "i1", provider: "manual", amountCents: 12000, currency: "USD", status: "open", dueAt: "2026-12-01T00:00:00Z",
  paidAt: null, graceUntil: null, storageGb: null, voidReason: null, paymentReference: null, ...extra,
});

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
beforeEach(() => {
  vi.resetAllMocks();
  api.getPlatformBilling.mockResolvedValue({ workspaces: [row], nextCursor: null });
  api.getPlatformWorkspaceBilling.mockResolvedValue({
    workspace: { ...row, planConfig: { tierName: "standard", storageQuotaBytes: 2e12, burstPercent: 10, overageEnabled: false, currency: "USD" } },
    billedBytes: 1.4e12,
    previewBytes: 0,
    quotaState: row.quotaState,
    invoices: [invoice()],
  });
  api.listPlatformWorkspaces.mockResolvedValue({ workspaces: [{ ...row, memberCount: 0, payoutsEnabled: false }], nextCursor: null });
  api.listAccessRequests.mockResolvedValue({ accessRequests: [] });
  for (const command of ["updateWorkspaceStatus", "updateWorkspaceSettings", "recordInvoicePayment", "voidPlatformInvoice", "createPlatformInvoice", "resendOwnerInvitation"] as const) {
    api[command].mockResolvedValue({});
  }
});
afterEach(cleanup);

const press = async (name: string | RegExp) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
};
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const open = async () => {
  renderWithTooltips(<PlatformConsole />);
  const cell = await screen.findByText("Acme Post");
  await act(async () => {
    fireEvent.click(cell);
  });
  await screen.findByRole("heading", { name: "Invoices" });
};

describe("amounts", () => {
  it("are typed in whole units and sent in hundredths, without a float on the way", () => {
    expect([toCents("0.1"), toCents("0.2"), toCents("19.99"), toCents("1200"), toCents("8.2")]).toEqual([10, 20, 1999, 120000, 820]);
    for (const wrong of ["", "0", "-1", "1.999", "1,200", "1e3", "abc"]) expect(toCents(wrong)).toBeNull();
    expect(money(12000, "USD")).toBe("$120.00");
    expect(storageUsed(1.4e12, 2e12)).toBe("1.4 TB of 2.0 TB");
  });
});

describe("the list", () => {
  it("shows each agency's storage and what it owes, and narrows by search and status", async () => {
    renderWithTooltips(<PlatformConsole />);
    expect(await screen.findByText("Acme Post")).toBeTruthy();
    expect(screen.getByText("$120.00")).toBeTruthy();
    expect(screen.getByText("1.4 TB of 2.0 TB")).toBeTruthy();
    type("Search by name or address", "ac");
    type("Status", "read_only");
    await waitFor(() => expect(api.getPlatformBilling).toHaveBeenLastCalledWith({ cursor: undefined, search: "ac", status: "read_only" }));
  });
});

it("gives every control of the console a name", async () => {
  await open();
  expect(unnamed()).toEqual([]);
});

describe("a workspace", () => {
  it("records a payment only after a second press that names the workspace and the amount", async () => {
    await open();
    await press("Record payment");
    type("Reference (optional)", "UTR 4411");
    await press("Record it as paid");
    expect(api.recordInvoicePayment).not.toHaveBeenCalled();
    await press("Confirm $120.00 from Acme Post");
    expect(api.recordInvoicePayment).toHaveBeenCalledExactlyOnceWith(
      "w1", "i1", { method: "bank_transfer", reference: "UTR 4411" }, expect.any(String),
    );
  });

  it("voids only with a reason, and says a refusal in fixed words", async () => {
    api.voidPlatformInvoice.mockRejectedValue(new ApiClientError(409, "INVOICE_NOT_VOIDABLE", "server words"));
    await open();
    await press("Void");
    expect(screen.getByRole("button", { name: "Void it" }).getAttribute("aria-disabled")).toBe("true");
    type(/^Reason \(seen by platform admins only\)/, "Entered twice");
    await press("Void it");
    await press("Confirm void of $120.00 to Acme Post");
    expect(mocks.push).toHaveBeenLastCalledWith({ message: "A paid invoice cannot be voided.", tone: "urgent" });
  });

  it("locks an active workspace only with a reason, on the version it was read at", async () => {
    await open();
    expect(screen.getByRole("button", { name: "Lock read-only" }).getAttribute("aria-disabled")).toBe("true");
    type(/^Reason for a lock/, "Chargeback");
    await press("Lock read-only");
    await press("Confirm: lock read-only Acme Post");
    expect(api.updateWorkspaceStatus).toHaveBeenCalledExactlyOnceWith("w1", "read_only", 4, "Chargeback");
  });

  it.each([
    ["overdue", true],
    ["admin", false],
  ])("offers support's own lock over a lock that is %s: %s", async (lockSource, offered) => {
    const data = await api.getPlatformWorkspaceBilling();
    api.getPlatformWorkspaceBilling.mockResolvedValue({ ...data, workspace: { ...data.workspace, status: "read_only", lockSource } });
    await open();
    expect(screen.queryByRole("button", { name: "Lock by support" }) !== null).toBe(offered);
    if (!offered) return;
    expect(screen.getByRole("button", { name: "Lock by support" }).getAttribute("aria-disabled")).toBe("true");
    type(/^Reason for a lock/, "Chargeback");
    await press("Lock by support");
    await press("Confirm: lock by support Acme Post");
    expect(api.updateWorkspaceStatus).toHaveBeenCalledExactlyOnceWith("w1", "read_only", 4, "Chargeback");
  });

  it("sends prices in hundredths and offers the owner's invitation while nobody has joined", async () => {
    await open();
    type("Price per period", "99.90");
    await press("Save prices");
    await press("Confirm $99.90 for Acme Post");
    expect(api.updateWorkspaceSettings).toHaveBeenCalledExactlyOnceWith("w1", { priceCents: 9990, currency: "USD" });
    await press("Resend owner invitation");
    await press("Confirm: mail the owner of Acme Post");
    expect(api.resendOwnerInvitation).toHaveBeenCalledExactlyOnceWith("w1", expect.any(String));
  });
});

describe("44px in the console, whatever is inside it", () => {
  const css = readFileSync(resolve(process.cwd(), "src/styles/theme.css"), "utf8");
  const rule = (selector: string) => css.slice(css.indexOf(`${selector} {`)).split("}")[0]!;

  it("holds inside a table that names its own density, such as its Load more", () => {
    expect(rule('[data-density="console"] [data-density]')).toContain("--control-h-flat: 44px");
  });

  it("holds for the close button of a toast, which is drawn outside it", () => {
    expect(rule('body:has([data-density="console"]) [data-sonner-toast] [data-close-button]::after')).toContain("inset: -6px -19px -20px -7px");
  });
});

describe("a currency without a price", () => {
  it("is refused in words, not saved and dropped", async () => {
    await open();
    type("Currency", "EUR");
    expect(screen.getByRole("alert").textContent).toBe("Enter a price per period to change the currency.");
    type("Price per extra GB", "2");
    expect(screen.getByRole("button", { name: "Save prices" }).getAttribute("aria-disabled")).toBe("true");
    type("Price per period", "90");
    expect(screen.queryByRole("alert")).toBeNull();
    await press("Save prices");
    await press("Confirm €90.00 for Acme Post");
    expect(api.updateWorkspaceSettings).toHaveBeenCalledExactlyOnceWith("w1", { priceCents: 9000, currency: "EUR", storagePricePerGbCents: 200 });
  });
});

describe("access requests", () => {
  it.each([
    ["Approve", "approved"],
    ["Reject", "rejected"],
    ["Archive", "archived"],
  ])("%s takes a second press", async (label, status) => {
    api.listAccessRequests.mockResolvedValue({
      accessRequests: [{ id: "r1", agencyName: "Nova", name: "N", email: "n@nova.test", buyingRoute: "agency", teamSize: "5", status: "pending", createdAt: "2026-12-01T00:00:00Z" }],
    });
    api.updateAccessRequest.mockResolvedValue({});
    renderWithTooltips(<PlatformConsole />);
    await screen.findByText("Nova");
    await press(label);
    expect(api.updateAccessRequest).not.toHaveBeenCalled();
    await press(`Confirm: ${label.toLowerCase()} Nova`);
    expect(api.updateAccessRequest).toHaveBeenCalledExactlyOnceWith("r1", { status });
  });
});
