import { redirect } from "next/navigation";

/** Billing is a pane of Settings; old links and the provider's way back still work. */
export default function BillingPage() {
  redirect("/settings/billing");
}
