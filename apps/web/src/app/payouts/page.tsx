import type { Metadata } from "next";
import { PayoutsWorkspaceClient } from "@/components/payouts/payouts-workspace-client";

export const metadata: Metadata = { title: "Payouts" };

export default function PayoutsPage() {
  return <PayoutsWorkspaceClient />;
}
