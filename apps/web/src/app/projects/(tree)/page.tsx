import { Suspense } from "react";
import { ClientsPage } from "@/components/hierarchy/clients-page";

export default function ProjectsPage() {
  // The view, the layout and "+ New" are in the address, which needs a boundary to prerender.
  return (
    <Suspense>
      <ClientsPage />
    </Suspense>
  );
}
