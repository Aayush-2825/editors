"use client";

/**
 * Billing and storage (B7-PLAN §7.2), the owner's alone: amounts and storage are asked
 * for only once the workspace says this person may see them.
 */
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { InvoiceStatus } from "@repo/shared";
import { SettingsPanes } from "./settings-panes";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { Button } from "@/components/ui/button";
import { LoadMore } from "@/components/ui/data-table";
import { ErrorState } from "@/components/ui/error-state";
import { Field } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Section } from "@/components/ui/section";
import { SkeletonRows } from "@/components/ui/skeleton";
import { StatusLabel } from "@/components/ui/status-label";
import { useToast } from "@/components/ui/toast";
import { INVOICE_STATUS, day, WORKSPACE_STATUS } from "@/components/platform/status";
import { api, type BillingInvoiceRow } from "@/lib/api-client";
import { cn } from "@/lib/cn";
import { money, storageSize, storageUsed } from "@/lib/money";
import { errorCopy } from "@/lib/reason-copy";
import { useCursorList } from "@/lib/use-cursor-list";
import { useIntent } from "@/lib/use-intent";

const invoicesOf = (page: { invoices: BillingInvoiceRow[] }) => page.invoices;

export function BillingSettings() {
  const workspace = useQuery({ queryKey: ["billing", "workspace"], queryFn: () => api.getCurrentWorkspace() });
  const current = workspace.data;
  const sees = current?._perm.actions.includes("view_billing") ?? false;

  let body: React.ReactNode;
  if (workspace.error) {
    body = <ErrorState flat message={errorCopy(workspace.error)} onRetry={() => void workspace.refetch()} />;
  } else if (!current) {
    body = <SkeletonRows />;
  } else if (!sees) {
    body = <p className="text-body-sm text-fg-secondary">Only the agency owner can see billing and storage.</p>;
  } else {
    body = <BillingPane lockedBySupport={current.workspace.lockSource === "admin"} />;
  }

  return (
    <AppStudioFrame
      density="comfortable"
      mode="tenant"
      workspaceName={current?.workspace.name ?? "Studio"}
      workspaceStatus={current?.workspace.status}
      breadcrumbs={[{ label: "Settings" }, { label: "Billing and storage" }]}
    >
      <SettingsPanes current="billing">{body}</SettingsPanes>
    </AppStudioFrame>
  );
}

/** DESIGN_SYSTEM 6.8: informative, attention from 80%, urgent from 95%. */
const meterFill = (percent: number) => (percent >= 95 ? "bg-status-urgent" : percent >= 80 ? "bg-status-attention" : "bg-status-info");

function BillingPane({ lockedBySupport }: { lockedBySupport: boolean }) {
  const client = useQueryClient();
  const billing = useQuery({ queryKey: ["billing", "summary"], queryFn: () => api.getWorkspaceBilling(), staleTime: 0 });
  const invoices = useCursorList({
    queryKey: ["billing-invoices"],
    fetchPage: (cursor: string | undefined, signal: AbortSignal) => api.listBillingInvoices(undefined, { cursor }, signal),
    itemsOf: invoicesOf,
  });
  const { push } = useToast();
  const intent = useIntent();
  const [gigabytes, setGigabytes] = React.useState("100");
  const [busy, setBusy] = React.useState(false);

  if (billing.error) {
    return <ErrorState flat message={errorCopy(billing.error, "Billing could not be loaded.")} onRetry={() => void billing.refetch()} />;
  }
  const data = billing.data;
  if (!data) return <SkeletonRows />;

  const can = (action: string) => data._perm.actions.includes(action);
  const { planConfig, quotaState } = data;
  const currency = planConfig.currency ?? "USD";
  const percent = quotaState.percentUsed;
  const status = data.workspaceStatus as keyof typeof WORKSPACE_STATUS;
  const gb = Number(gigabytes);
  const isGbRight = Number.isInteger(gb) && gb >= 1 && gb <= 1000;
  const pricePerGb = planConfig.storagePricePerGbCents;
  const mayPay = can("billing_pay") && !lockedBySupport && planConfig.priceCents !== undefined;

  /** Makes the invoice once, then opens the provider's page. Payment is confirmed by the provider alone. */
  const order = async <B,>(body: B, send: (body: B, key: string) => Promise<{ checkoutUrl: string }>, done: string) => {
    setBusy(true);
    try {
      const { checkoutUrl } = await intent(body, send);
      push({ message: done, tone: "success" });
      if (checkoutUrl) window.open(checkoutUrl, "_blank", "noopener,noreferrer");
    } catch (error) {
      push({ message: errorCopy(error, "The invoice could not be made. Try again."), tone: "urgent" });
    }
    await client.invalidateQueries({ queryKey: ["billing"] });
    await invoices.reload();
    setBusy(false);
  };
  const pay = (provider: "stripe" | "razorpay") =>
    order({ provider }, (body, key) => api.createBillingInvoice(body, key), "Invoice created.");

  return (
    <div className="flex max-w-2xl flex-col">
      {percent >= 85 || status !== "active" ? (
        <p role="status" className="border-l-2 border-status-attention pl-3 text-body-sm text-fg-primary">
          {status === "active"
            ? `Storage is ${percent}% full.`
            : lockedBySupport
              ? "Locked by support. Contact support to open this workspace again."
              : status === "read_only"
                ? "This workspace is read-only until the unpaid invoice is settled. Files and playback stay available."
                : status === "past_due"
                  ? "A payment is overdue. Pay it to keep the workspace open."
                  : "This workspace is suspended."}
        </p>
      ) : null}

      <Section title="Plan" divided>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-body-sm">
          <dt className="text-fg-secondary">Plan</dt>
          <dd>{planConfig.tierName}</dd>
          <dt className="text-fg-secondary">Status</dt>
          <dd>{WORKSPACE_STATUS[status] ? <StatusLabel {...WORKSPACE_STATUS[status]} /> : status}</dd>
          {planConfig.priceCents === undefined ? null : (
            <>
              <dt className="text-fg-secondary">Price per period</dt>
              <dd className="tabular-nums">{money(planConfig.priceCents, currency)}</dd>
            </>
          )}
        </dl>
        {planConfig.priceCents === undefined ? (
          <p className="text-body-sm text-fg-secondary">Your plan has no price yet. Contact support.</p>
        ) : null}
        {mayPay ? (
          <div className="flex flex-wrap gap-2">
            <Button flat variant={status === "active" ? "secondary" : "primary"} loading={busy} onClick={() => void pay("stripe")}>
              Pay with Stripe
            </Button>
            <Button flat loading={busy} onClick={() => void pay("razorpay")}>
              Pay with Razorpay
            </Button>
          </div>
        ) : null}
      </Section>

      <Section title="Storage" divided>
        <p className="text-body-sm tabular-nums">{`${storageUsed(data.billedBytes, planConfig.storageQuotaBytes)} · ${percent}% used`}</p>
        <div
          role="meter"
          aria-label="Storage used"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.min(percent, 100)}
          aria-valuetext={`${percent}%`}
          className="h-1 bg-inset"
        >
          <div className={cn("h-full", meterFill(percent))} style={{ width: `${Math.min(percent, 100)}%` }} />
        </div>
        <p className="text-caption text-fg-muted">{`Previews (${storageSize(data.previewBytes)}) are not billed.`}</p>
        {can("billing_purchase_storage") ? (
          <div className="flex flex-col gap-2">
            <Field label="Extra gigabytes">
              {(id) => (
                <Input flat id={id} type="number" min={1} max={1000} step={1} className="w-32" value={gigabytes} onChange={(event) => setGigabytes(event.target.value)} />
              )}
            </Field>
            <p className="text-caption text-fg-muted">
              {pricePerGb === undefined
                ? "Extra storage has no price yet. Contact support to add it."
                : `${money(pricePerGb, currency)} per GB. The space is added once the payment is confirmed.`}
            </p>
            <Button
              flat
              className="self-start"
              loading={busy}
              inert={!isGbRight || pricePerGb === undefined}
              onClick={() =>
                void order(
                  { gigabytes: gb, provider: "manual" as const },
                  (body, key) => api.purchaseStorage(body, key),
                  `Invoice created for ${gb} GB.`,
                )
              }
            >
              Add storage
            </Button>
          </div>
        ) : null}
      </Section>

      <Section
        title={`Invoices (${invoices.items.length}${invoices.hasMore ? "+" : ""})`}
        divided
        action={{ label: "Refresh", onClick: () => void Promise.all([billing.refetch(), invoices.reload()]) }}
      >
        {invoices.error ? (
          <p className="text-body-sm text-fg-muted">{errorCopy(invoices.error, "Could not load invoices.")}</p>
        ) : invoices.loading ? (
          <SkeletonRows />
        ) : invoices.items.length === 0 ? (
          <p className="text-body-sm text-fg-muted">No invoices yet.</p>
        ) : (
          <ul>
            {invoices.items.map((invoice) => (
              <InvoiceLine key={invoice.id} invoice={invoice} />
            ))}
          </ul>
        )}
        {invoices.hasMore ? <LoadMore flat loading={invoices.loadingMore} onClick={invoices.loadMore} /> : null}
      </Section>
    </div>
  );
}

const METHOD: Record<string, string> = { provider: "online", bank_transfer: "by bank transfer", cash: "in cash", other: "another way" };

function InvoiceLine({ invoice }: { invoice: BillingInvoiceRow }) {
  const isWaiting = invoice.status === "open" && invoice.provider !== "manual";
  const words =
    invoice.status === "paid" && invoice.paidAt
      ? `Paid ${day(invoice.paidAt)}${invoice.paymentMethod ? ` ${METHOD[invoice.paymentMethod]}` : ""}`
      : `Due ${day(invoice.dueAt)}${invoice.graceUntil ? ` · locks ${day(invoice.graceUntil)}` : ""}`;
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-subtle py-2 first:border-t-0">
      <span className="flex flex-col">
        <span className="text-body-sm text-fg-strong tabular-nums">
          {money(invoice.amountCents, invoice.currency)}
          {invoice.storageGb ? ` · ${invoice.storageGb} GB of storage` : ""}
        </span>
        <span className="text-caption text-fg-muted">{words}</span>
      </span>
      <span className="flex items-center gap-2">
        {isWaiting ? <span className="text-caption text-fg-muted">Waiting for confirmation</span> : null}
        {INVOICE_STATUS[invoice.status as InvoiceStatus] ? <StatusLabel {...INVOICE_STATUS[invoice.status as InvoiceStatus]} /> : invoice.status}
      </span>
    </li>
  );
}
