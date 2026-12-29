"use client";

/** What is owed, with the page's one Pay button, and every invoice with its lines (BILLING-AUTOMATION-PLAN §11). */
import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import type { InvoiceStatus } from "@repo/shared";
import { INVOICE_STATUS, day } from "@/components/platform/status";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";
import { SkeletonRows } from "@/components/ui/skeleton";
import { StatusLabel } from "@/components/ui/status-label";
import { api, type BillingInvoiceDetail, type BillingInvoiceRow } from "@/lib/api-client";
import { money } from "@/lib/money";
import { errorCopy } from "@/lib/reason-copy";
import { useIntent } from "@/lib/use-intent";

export type OnlineProvider = "stripe" | "razorpay";

const METHOD: Record<string, string> = { provider: "online", bank_transfer: "by bank transfer", cash: "in cash", other: "another way" };
const PROVIDER_NAME: Record<OnlineProvider, string> = { stripe: "Stripe", razorpay: "Razorpay" };

export const isUnpaid = (invoice: BillingInvoiceRow) => invoice.status === "open" || invoice.status === "overdue";

/** What the invoice is for, in one line. */
export function invoiceTitle(invoice: BillingInvoiceRow): string {
  if (invoice.storageGb) return `${invoice.storageGb} GB of storage`;
  if (invoice.kind === "setup") return "Setup fee";
  if (invoice.periodStart && invoice.periodEnd) return `${day(invoice.periodStart)} to ${day(invoice.periodEnd)}`;
  return "Plan";
}

const invoiceWords = (invoice: BillingInvoiceRow) =>
  invoice.status === "paid" && invoice.paidAt
    ? `Paid ${day(invoice.paidAt)}${invoice.paymentMethod ? ` ${METHOD[invoice.paymentMethod]}` : ""}`
    : invoice.status === "void"
      ? "Cancelled"
      : `Due ${day(invoice.dueAt)}${invoice.graceUntil ? ` · locks ${day(invoice.graceUntil)}` : ""}`;

const PAYMENT_WORDS: Record<NonNullable<BillingInvoiceDetail["lastPayment"]>, string> = {
  duplicate: "We received this payment twice. We will contact you.",
  mismatch: "The amount we received does not match this invoice. We will contact you.",
  confirming: "We are confirming your payment.",
  failed: "The last payment didn't go through.",
};

const useInvoiceDetail = (invoiceId: string) =>
  useQuery({ queryKey: ["billing", "invoice", invoiceId], queryFn: () => api.getBillingInvoice(invoiceId), staleTime: 0 });

export interface AmountDueProps {
  invoice: BillingInvoiceRow;
  providers: readonly OnlineProvider[];
  canPay: boolean;
  /** Back from the payment page and no message yet: `waiting` for the first minute, `slow` after it. */
  returning: "waiting" | "slow" | null;
}

export function AmountDue({ invoice, providers, canPay, returning }: AmountDueProps) {
  const detail = useInvoiceDetail(invoice.id);
  const intent = useIntent();
  const [busy, setBusy] = React.useState(false);
  const [refusal, setRefusal] = React.useState<string | null>(null);
  // Set at once, unlike `busy`: a second press can land before the button is drawn busy.
  const isOpening = React.useRef(false);
  const lastPayment = detail.data?.lastPayment ?? null;
  const isConfirming = returning !== null || lastPayment === "confirming";

  const pay = async (provider: OnlineProvider) => {
    if (isOpening.current) return;
    isOpening.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      const { url } = await intent({ invoiceId: invoice.id, provider }, (body, key) => api.checkoutInvoice(body.invoiceId, body.provider, key));
      window.location.assign(url);
    } catch (error) {
      setRefusal(errorCopy(error, "The payment page couldn't be opened. Try again."));
      isOpening.current = false;
      setBusy(false);
    }
  };

  const words =
    returning === "slow"
      ? "This can take a few minutes. You can leave this page."
      : isConfirming
        ? PAYMENT_WORDS.confirming
        : lastPayment
          ? PAYMENT_WORDS[lastPayment]
          : null;

  return (
    <div className="flex flex-col gap-3">
      <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-h1 text-fg-strong tabular-nums">{money(invoice.amountCents, invoice.currency)}</span>
        <span className="text-body-sm text-fg-secondary">{[invoice.number, invoiceTitle(invoice), invoiceWords(invoice)].filter(Boolean).join(" · ")}</span>
      </p>
      {words ? (
        <p role="status" className="text-body-sm text-fg-primary">
          {words}
        </p>
      ) : null}
      {refusal ? (
        <p role="alert" className="text-body-sm text-status-urgent-fg">
          {refusal}
        </p>
      ) : null}
      {!canPay ? null : providers.length === 0 ? (
        <p className="text-body-sm text-fg-secondary">Online payment is not set up yet. Contact support to pay an invoice.</p>
      ) : (
        // One provider takes one currency, so there is one button.
        <Button
          flat
          variant="primary"
          className="self-start pointer-coarse:min-h-11"
          loading={busy}
          inert={isConfirming}
          onClick={() => void pay(providers[0]!)}
        >
          {`Pay with ${PROVIDER_NAME[providers[0]!]}`}
        </Button>
      )}
    </div>
  );
}

export function InvoiceRowItem({ invoice }: { invoice: BillingInvoiceRow }) {
  const [isOpen, setOpen] = React.useState(false);
  const panel = React.useId();
  const status = INVOICE_STATUS[invoice.status as InvoiceStatus];
  return (
    <li className="border-t border-subtle first:border-t-0">
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={panel}
        onClick={() => setOpen(!isOpen)}
        className="flex min-h-row-flat w-full flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2 text-left -outline-offset-2 hover:bg-raised pointer-coarse:min-h-11"
      >
        <span className="flex min-w-0 flex-col">
          <span className="text-body-sm text-fg-strong">{[invoice.number, invoiceTitle(invoice)].filter(Boolean).join(" · ")}</span>
          <span className="text-caption text-fg-muted">{invoiceWords(invoice)}</span>
        </span>
        <span className="flex items-center gap-4">
          <span className="text-body-sm text-fg-strong tabular-nums">{money(invoice.amountCents, invoice.currency)}</span>
          {status ? <StatusLabel {...status} /> : invoice.status}
        </span>
      </button>
      <div id={panel}>{isOpen ? <InvoiceLines invoice={invoice} /> : null}</div>
    </li>
  );
}

function InvoiceLines({ invoice }: { invoice: BillingInvoiceRow }) {
  const detail = useInvoiceDetail(invoice.id);
  if (detail.error) {
    return <ErrorState flat message={errorCopy(detail.error, "The invoice could not be loaded.")} onRetry={() => void detail.refetch()} />;
  }
  if (!detail.data) return <SkeletonRows />;
  const { lines, lastPayment, receiptNumber } = detail.data;
  return (
    <div className="flex flex-col gap-2 pb-3 pl-4">
      {lines.length === 0 ? (
        <p className="text-body-sm text-fg-muted">This invoice has no lines.</p>
      ) : (
        <dl className="flex flex-col gap-1 text-body-sm">
          {lines.map((line, index) => (
            <div key={index} className="flex justify-between gap-4">
              <dt className="min-w-0 text-fg-secondary">{line.description}</dt>
              <dd className="shrink-0 tabular-nums">{money(line.amountCents, invoice.currency)}</dd>
            </div>
          ))}
        </dl>
      )}
      {lastPayment ? <p className="text-body-sm text-fg-primary">{PAYMENT_WORDS[lastPayment]}</p> : null}
      {receiptNumber ? (
        <Link href={`/settings/billing/receipts/${encodeURIComponent(invoice.id)}`} className="self-start text-body-sm font-semibold text-accent-text underline-offset-2 hover:underline pointer-coarse:flex pointer-coarse:min-h-11 pointer-coarse:items-center">
          {`Receipt ${receiptNumber}`}
        </Link>
      ) : null}
    </div>
  );
}
