import * as React from "react";
import type { Metadata } from "next";
import { TeamPage } from "@/components/team/team-page";

export const metadata: Metadata = { title: "Team" };

export default function Page() {
  // The tab, the filters and the person that is open are in the address.
  return (
    <React.Suspense>
      <TeamPage />
    </React.Suspense>
  );
}
