"use client";

/**
 * Billing and storage (B7-PLAN §7.2, BILLING-AUTOMATION-PLAN §11), the owner's alone:
 * amounts and storage are asked for only once the workspace says this person may see them.
 */
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BillingDetailsForm } from "./billing-details";
import { AmountDue, InvoiceRowItem, isUnpaid } from "./billing-invoices";
import { SettingsPanes } from "./settings-panes";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { Button } from "@/components/ui/button";
import { LoadMore } from "@/components/ui/data-table";
import { ErrorState } from "@/components/ui/error-state";
import { Field } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { PageFrame } from "@/components/ui/page-frame";
import { Section } from "@/components/ui/section";
import { SkeletonRows } from "@/components/ui/skeleton";
import { StatusLabel } from "@/components/ui/status-label";
import { useToast } from "@/components/ui/toast";
import { day, WORKSPACE_STATUS } from "@/components/platform/status";
import { api, type BillingInvoiceRow } from "@/lib/api-client";
import { cn } from "@/lib/cn";
import { money, storageSize, storageUsed } from "@/lib/money";
import { errorCopy } from "@/lib/reason-copy";
import { useCursorList } from "@/lib/use-cursor-list";
import { useIntent } from "@/lib/use-intent";
import { CodecArt } from "@/components/icons/codec-art";
import { EmptyState } from "@/components/ui/empty-state";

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

/** The invoice the person has just come back from paying, as the return address names it. */
function useReturnedInvoice() {
  // Only drawn in the browser, after the first answers.
  const [invoiceId] = React.useState(() => new URLSearchParams(window.location.search).get("returned"));
  return invoiceId;
}

const REREAD_EVERY_MS = 5_000;
const REREAD_FOR_MS = 60_000;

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
  // Set at once, unlike `busy`: a second press can land before the button is drawn busy.
  const isOrdering = React.useRef(false);

  // Back from the payment page: read again for a minute, and never call it paid before the server does.
  const returned = useReturnedInvoice();
  const isAwaited = invoices.items.some((invoice) => invoice.id === returned && isUnpaid(invoice));
  const [isSlow, setSlow] = React.useState(false);
  const reread = () => void Promise.all([client.invalidateQueries({ queryKey: ["billing"] }), invoices.reload()]);
  const onTick = React.useEffectEvent(reread);
  React.useEffect(() => {
    if (!isAwaited) return;
    const every = setInterval(() => onTick(), REREAD_EVERY_MS);
    const stop = setTimeout(() => {
      clearInterval(every);
      setSlow(true);
    }, REREAD_FOR_MS);
    return () => {
      clearInterval(every);
      clearTimeout(stop);
    };
  }, [isAwaited]);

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
  // The most pressing one has the page's one Pay button; the next takes it once this is paid.
  // A plan invoice can lock the workspace, so it comes before an optional one, whatever their dates.
  const optional = (invoice: { kind?: string }) => Number(invoice.kind !== "plan");
  // One being confirmed gives the card up while another can be paid.
  const unpaid = invoices.items.filter(isUnpaid).sort((a, b) => optional(a) - optional(b) || a.dueAt.localeCompare(b.dueAt));
  const payable = unpaid.filter((invoice) => !invoice.isConfirming);
  const candidates = payable.length > 0 ? payable : unpaid;
  const due = candidates.find((invoice) => invoice.id === returned) ?? candidates[0];
  const rowProvider = can("billing_pay") ? (data.providers[0] ?? null) : null;

  // Said here for an invoice the card has moved past; the card says it for its own.
  const passedOver = unpaid.filter((invoice) => invoice.id !== due?.id && (invoice.isConfirming || (invoice.id === returned && isAwaited)));
  const confirmingWords = (invoice: BillingInvoiceRow) => {
    const reference = invoice.number ?? invoice.id;
    if (invoice.id !== returned) return `We are confirming your payment for ${reference}. If this stays, contact support and quote ${reference}.`;
    return isSlow ? `Still confirming. Check back shortly, or contact support and quote ${reference}.` : `We are confirming your payment for ${reference}.`;
  };

  /** A request: the space is added when support records the payment. */
  const orderStorage = async () => {
    if (isOrdering.current) return;
    isOrdering.current = true;
    setBusy(true);
    try {
      await intent({ gigabytes: gb, provider: "manual" as const }, (body, key) => api.purchaseStorage(body, key));
      push({ message: `Invoice created for ${gb} GB.`, tone: "success" });
    } catch (error) {
      push({ message: errorCopy(error, "The invoice could not be made. Try again."), tone: "urgent" });
    }
    await client.invalidateQueries({ queryKey: ["billing"] });
    await invoices.reload();
    isOrdering.current = false;
    setBusy(false);
  };

  const banner =
    percent >= 85 || status !== "active" ? (
      <p role="status" className="border-l-2 border-status-attention pl-3 text-body-sm text-fg-primary xl:col-span-5">
        {status === "active"
          ? `Storage is ${percent}% full.`
          : lockedBySupport
            ? "Locked by support. Contact support to open this workspace again."
            : status === "read_only"
              ? "This workspace is read-only until the unpaid invoice is settled. Files and playback stay available."
              : status === "past_due"
                ? "A payment is overdue. Settle it to keep the workspace open."
                : "This workspace is suspended."}
      </p>
    ) : null;

  return (
    <PageFrame variant="dashboard" split>
      {banner}
      <div className="flex min-w-0 flex-col xl:col-span-3">
        <Section title={due ? "Amount due" : "Next invoice"} divided>
          {passedOver.map((invoice) => (
            <p key={invoice.id} role="status" className="text-body-sm text-fg-primary">
              {confirmingWords(invoice)}
            </p>
          ))}
          {due ? (
            <AmountDue
              key={due.id}
              invoice={due}
              providers={data.providers}
              canPay={can("billing_pay")}
              returning={due.id === returned && isAwaited ? (isSlow ? "slow" : "waiting") : null}
              onRefused={reread}
            />
          ) : planConfig.priceCents === undefined ? (
            <p className="text-body-sm text-fg-secondary">Your plan has no price yet. We will contact you.</p>
          ) : data.nextInvoiceDate ? (
            <p className="text-body-sm text-fg-secondary">{`${money(planConfig.priceCents, currency)} plus any usage and tax, on ${day(data.nextInvoiceDate)}.`}</p>
          ) : (
            <p className="text-body-sm text-fg-secondary">Nothing to pay now.</p>
          )}
          {due && data.nextInvoiceDate ? <p className="text-caption text-fg-muted">{`Next invoice on ${day(data.nextInvoiceDate)}.`}</p> : null}
        </Section>

        <Section
          title={`Invoices (${invoices.items.length}${invoices.hasMore ? "+" : ""})`}
          divided
          action={{ label: "Refresh", onClick: reread }}
        >
          {invoices.error ? (
            <ErrorState flat message={errorCopy(invoices.error, "Could not load invoices.")} onRetry={() => void invoices.reload()} />
          ) : invoices.loading ? (
            <SkeletonRows />
          ) : invoices.items.length === 0 ? (
            <EmptyState
              flat
              icon={<CodecArt name="empty-invoices" />}
              message={data.nextInvoiceDate ? `No invoices yet. The first one is made on ${day(data.nextInvoiceDate)}.` : "No invoices yet."}
            />
          ) : (
            <ul>
              {invoices.items.map((invoice) => (
                <InvoiceRowItem
                  key={invoice.id}
                  invoice={invoice}
                  hasActions={rowProvider !== null}
                  provider={isUnpaid(invoice) ? rowProvider : null}
                  isConfirming={invoice.isConfirming === true || (invoice.id === returned && isAwaited && !isSlow)}
                  onRefused={reread}
                />
              ))}
            </ul>
          )}
          {invoices.hasMore ? <LoadMore flat loading={invoices.loadingMore} onClick={invoices.loadMore} /> : null}
        </Section>
      </div>

      <div className="flex min-w-0 flex-col xl:col-span-2">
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
              className="self-start pointer-coarse:min-h-11"
              loading={busy}
              inert={!isGbRight || pricePerGb === undefined}
              onClick={() => void orderStorage()}
            >
              Add storage
            </Button>
          </div>
        ) : null}
      </Section>

      {can("billing_pay") ? (
        <Section title="Details on receipts" divided>
          <BillingDetailsForm saved={data.profile} onSaved={() => billing.refetch()} />
        </Section>
      ) : null}
      </div>
    </PageFrame>
  );
}
