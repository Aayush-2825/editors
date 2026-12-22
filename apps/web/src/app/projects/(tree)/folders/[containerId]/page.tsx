import { Suspense } from "react";
import { NodesPage } from "@/components/hierarchy/nodes-page";

export default async function FolderPage({ params }: { params: Promise<{ containerId: string }> }) {
  const { containerId } = await params;
  return (
    <Suspense>
      <NodesPage key={containerId} place={{ parentId: decodeURIComponent(containerId) }} />
    </Suspense>
  );
}
