import * as React from "react";
import { PortalHome } from "@/components/portal/portal-home";

export default function PortalPage() {
  // The open folder or project is in the address.
  return (
    <React.Suspense>
      <PortalHome />
    </React.Suspense>
  );
}
