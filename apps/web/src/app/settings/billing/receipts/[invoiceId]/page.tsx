import type { Metadata } from "next";
import { BillingReceiptPage } from "@/components/settings/billing-receipt";

export const metadata: Metadata = { title: "Receipt" };

export default async function ReceiptRoute({ params }: { params: Promise<{ invoiceId: string }> }) {
  const { invoiceId } = await params;
  return <BillingReceiptPage invoiceId={invoiceId} />;
}
