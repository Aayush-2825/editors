"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import { VersionPage } from "@/components/review/version-page";

export default function VideoReviewPage() {
  const { projectId, versionId } = useParams<{ projectId: string; versionId: string }>();
  // `useSearchParams`, under nuqs, needs a boundary to prerender.
  return (
    <React.Suspense>
      <VersionPage projectId={projectId} versionId={versionId} />
    </React.Suspense>
  );
}
