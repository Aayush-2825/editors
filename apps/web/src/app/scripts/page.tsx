import * as React from "react";
import { ScriptsPage } from "@/components/scripts/scripts-page";
import { SkeletonRows } from "@/components/ui/skeleton";

/** The view and the search are in the address, which a page made ahead of time does not have. */
export default function Page() {
  return (
    <React.Suspense fallback={<SkeletonRows />}>
      <ScriptsPage />
    </React.Suspense>
  );
}
