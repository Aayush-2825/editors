import { Suspense } from "react";
import { NodesPage } from "@/components/hierarchy/nodes-page";

/** `clientId` is `none` for the projects without a client. */
export default async function ClientPage({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  return (
    <Suspense>
      <NodesPage key={clientId} place={{ clientId: decodeURIComponent(clientId) }} />
    </Suspense>
  );
}
