"use client";

import { useParams } from "next/navigation";
import { PortalCanvas } from "@/components/canvas-outside/portal-canvas";

export default function PortalCanvasPage() {
  const { projectId } = useParams<{ projectId: string }>();
  return <PortalCanvas projectId={projectId} />;
}
