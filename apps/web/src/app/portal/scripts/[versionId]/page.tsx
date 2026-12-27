"use client";

import { useParams } from "next/navigation";
import { PortalScriptReview } from "@/components/portal/script-review";

export default function PortalScriptPage() {
  const { versionId } = useParams<{ versionId: string }>();
  return <PortalScriptReview versionId={versionId} />;
}
