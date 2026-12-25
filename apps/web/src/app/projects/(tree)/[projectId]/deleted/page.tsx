import { Suspense } from "react";
import { ProjectDeletedPage } from "@/components/deleted/project-deleted-page";

export default async function DeletedOfProjectPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  return (
    <Suspense>
      <ProjectDeletedPage key={projectId} projectId={decodeURIComponent(projectId)} />
    </Suspense>
  );
}
