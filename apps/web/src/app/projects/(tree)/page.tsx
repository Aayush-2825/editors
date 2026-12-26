import { Suspense } from "react";
import type { Metadata } from "next";
import { ClientsPage } from "@/components/hierarchy/clients-page";

export const metadata: Metadata = { title: "Projects" };

export default function ProjectsPage() {
  // The view, the layout and "+ New" are in the address, which needs a boundary to prerender.
  return (
    <Suspense>
      <ClientsPage />
    </Suspense>
  );
}
