import * as React from "react";
import type { Metadata } from "next";
import { PortalHome } from "@/components/portal/portal-home";

export const metadata: Metadata = { title: "Your videos" };

export default function PortalPage() {
  // The open folder or project is in the address.
  return (
    <React.Suspense>
      <PortalHome />
    </React.Suspense>
  );
}
