"use client";

import { useParams } from "next/navigation";
import { PortalBoardReview } from "@/components/portal/board-review";

export default function PortalStoryboardPage() {
  const { versionId } = useParams<{ versionId: string }>();
  return <PortalBoardReview versionId={versionId} />;
}
