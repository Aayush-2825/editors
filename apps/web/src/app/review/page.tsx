import * as React from "react";
import type { Metadata } from "next";
import { ReviewQueuePage } from "@/components/review/review-queue";

export const metadata: Metadata = { title: "Review" };

export default function Page() {
  // The view and its filters are in the address.
  return (
    <React.Suspense>
      <ReviewQueuePage />
    </React.Suspense>
  );
}
