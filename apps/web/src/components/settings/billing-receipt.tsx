"use client";

/** One receipt on a page of its own, made for printing: the copy taken when the invoice was paid. */
import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { day } from "@/components/platform/status";
import { PageFrame } from "@/components/ui/page-frame";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";
import { SkeletonRows } from "@/components/ui/skeleton";
import { api } from "@/lib/api-client";
import { money } from "@/lib/money";
import { errorCopy } from "@/lib/reason-copy";

export function BillingReceiptPage({ invoiceId }: { invoiceId: string }) {
  const query = useQuery({ queryKey: ["billing", "receipt", invoiceId], queryFn: () => api.getBillingReceipt(invoiceId) });
  const data = query.data;
  return (
    <main className="min-h-dvh px-gutter py-6">
      <PageFrame variant="reading" className="gap-6">
        <div className="flex items-center justify-between gap-3 print:hidden">
          <Link href="/settings/billing" className="flex min-h-11 items-center text-body-sm font-semibold text-fg-secondary">
            Back to billing
          </Link>
          {data ? (
            <Button flat className="pointer-coarse:min-h-11" onClick={() => window.print()}>
              Print
            </Button>
          ) : null}
        </div>
        {query.error ? (
          <ErrorState flat message={errorCopy(query.error, "The receipt could not be loaded.")} onRetry={() => void query.refetch()} />
        ) : !data ? (
          <SkeletonRows />
        ) : (
          <article data-receipt className="flex flex-col gap-6 text-body-sm">
            <header className="flex flex-col gap-1">
              <h1 className="text-h1 text-fg-strong">{`Receipt ${data.receipt.number}`}</h1>
              <p className="text-fg-secondary">
                {[`Issued ${day(data.receipt.issuedAt)}`, data.invoice.number && `Invoice ${data.invoice.number}`].filter(Boolean).join(" · ")}
              </p>
            </header>
            <dl className="grid gap-4 sm:grid-cols-2">
              <div>
                <dt className="text-fg-secondary">From</dt>
                <dd>{data.receipt.seller.name}</dd>
              </div>
              <div>
                <dt className="text-fg-secondary">To</dt>
                <dd className="whitespace-pre-line wrap-break-word">
                  {[data.receipt.buyer.name, data.receipt.buyer.address, data.receipt.buyer.country, data.receipt.buyer.taxNumber].filter(Boolean).join("\n")}
                </dd>
              </div>
            </dl>
            <table className="w-full">
              <caption className="sr-only">What was paid for</caption>
              <tbody>
                {data.lines.map((line, index) => (
                  <tr key={index} className="border-b border-subtle">
                    <th scope="row" className="py-2 pr-4 text-left font-normal">
                      {line.description}
                    </th>
                    <td className="py-2 text-right tabular-nums">{money(line.amountCents, data.invoice.currency)}</td>
                  </tr>
                ))}
                <tr>
                  <th scope="row" className="py-2 pr-4 text-left font-semibold">
                    Total paid
                  </th>
                  <td className="py-2 text-right font-semibold tabular-nums">{money(data.invoice.amountCents, data.invoice.currency)}</td>
                </tr>
              </tbody>
            </table>
          </article>
        )}
      </PageFrame>
    </main>
  );
}
