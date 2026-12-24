import type { InvoiceStatus, SetupFeeStatus, WorkspaceStatus } from "@repo/shared";
import type { StatusName } from "@/components/ui/status";

export const WORKSPACE_STATUS: Record<WorkspaceStatus, { status: StatusName; label: string }> = {
  active: { status: "success", label: "Active" },
  past_due: { status: "attention", label: "Past due" },
  read_only: { status: "urgent", label: "Read-only" },
  suspended: { status: "urgent", label: "Suspended" },
};

export const INVOICE_STATUS: Record<InvoiceStatus, { status: StatusName; label: string }> = {
  open: { status: "attention", label: "Open" },
  overdue: { status: "urgent", label: "Overdue" },
  paid: { status: "success", label: "Paid" },
  void: { status: "neutral", label: "Void" },
};

export const SETUP_FEE: Record<SetupFeeStatus, string> = { pending: "Pending", paid: "Paid", waived: "Waived" };

export const day = (instant: string) =>
  new Date(instant).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
