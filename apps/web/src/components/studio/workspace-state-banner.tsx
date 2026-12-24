"use client";

/**
 * What the shell says about the workspace's state (B7-PLAN §7.3). Only the owner is told
 * why and sent to Billing; everyone else is told whom to ask.
 */
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { GRACE_PERIOD_DAYS } from "@repo/shared";
import { day } from "@/components/platform/status";
import { ReadOnlyBanner } from "@/components/ui/read-only-banner";
import { api, type BillingInvoiceRow } from "@/lib/api-client";

const BILLING = "/settings/billing";

/** The day the oldest unpaid plan invoice locks the workspace. */
function lockDate(invoices: readonly BillingInvoiceRow[]): string | null {
  const now = Date.now();
  const dates = invoices
    .filter((invoice) => !invoice.storageGb && (invoice.status === "open" || invoice.status === "overdue"))
    .filter((invoice) => new Date(invoice.dueAt).getTime() < now)
    .map((invoice) =>
      invoice.graceUntil
        ? new Date(invoice.graceUntil).getTime()
        : new Date(invoice.dueAt).getTime() + GRACE_PERIOD_DAYS * 86_400_000,
    );
  return dates.length === 0 ? null : new Date(Math.min(...dates)).toISOString();
}

function PastDueStrip() {
  const billing = useQuery({ queryKey: ["billing", "summary"], queryFn: () => api.getWorkspaceBilling() });
  const at = billing.data ? lockDate(billing.data.invoices) : null;
  return (
    <ReadOnlyBanner
      message={at ? `A payment is overdue. The workspace becomes read-only on ${day(at)}.` : "A payment is overdue."}
      billingHref={BILLING}
    />
  );
}

export function workspaceStateBanner({
  status,
  isOwner,
  lockSource,
}: {
  status: string | null | undefined;
  /** Whether the server lets this person see billing. */
  isOwner: boolean;
  lockSource?: "admin" | "overdue" | null;
}): React.ReactNode {
  if (status === "past_due") return isOwner ? <PastDueStrip /> : undefined;
  if (status !== "read_only") return undefined;
  if (!isOwner) return <ReadOnlyBanner message="This workspace is read-only. Contact your workspace owner." />;
  return (
    <ReadOnlyBanner
      message={
        lockSource === "admin"
          ? "This workspace is read-only: locked by support."
          : "This workspace is read-only until the unpaid invoice is settled."
      }
      billingHref={BILLING}
    />
  );
}
