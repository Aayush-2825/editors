import { Suspense } from "react";
import type { Metadata } from "next";
import { ProjectDeletedPage } from "@/components/deleted/project-deleted-page";

export const metadata: Metadata = { title: "Deleted in this project" };

export default async function DeletedOfProjectPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  return (
    <Suspense>
      <ProjectDeletedPage key={projectId} projectId={decodeURIComponent(projectId)} />
    </Suspense>
  );
}
