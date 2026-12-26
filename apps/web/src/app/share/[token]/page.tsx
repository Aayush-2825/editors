import type { Metadata } from "next";
import { GuestReview } from "@/components/guest/guest-review";

export const metadata: Metadata = { title: "Shared review" };

export default function SharePage() {
  return <GuestReview />;
}
