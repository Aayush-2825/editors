import * as React from "react";
import type { Metadata } from "next";
import { InboxPage } from "@/components/inbox/inbox-page";

export const metadata: Metadata = { title: "Inbox" };

export default function Page() {
  // The tab is in the address.
  return (
    <React.Suspense>
      <InboxPage />
    </React.Suspense>
  );
}
