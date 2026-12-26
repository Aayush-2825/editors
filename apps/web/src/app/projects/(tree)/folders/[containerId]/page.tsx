import { Suspense } from "react";
import type { Metadata } from "next";
import { NodesPage } from "@/components/hierarchy/nodes-page";

export const metadata: Metadata = { title: "Folder" };

export default async function FolderPage({ params }: { params: Promise<{ containerId: string }> }) {
  const { containerId } = await params;
  return (
    <Suspense>
      <NodesPage key={containerId} place={{ parentId: decodeURIComponent(containerId) }} />
    </Suspense>
  );
}
