import { Suspense } from "react";
import type { Metadata } from "next";
import { NodesPage } from "@/components/hierarchy/nodes-page";

export const metadata: Metadata = { title: "Client" };

/** `clientId` is `none` for the projects without a client. */
export default async function ClientPage({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  return (
    <Suspense>
      <NodesPage key={clientId} place={{ clientId: decodeURIComponent(clientId) }} />
    </Suspense>
  );
}
