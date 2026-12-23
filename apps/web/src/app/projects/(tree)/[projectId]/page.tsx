import { Suspense } from "react";
import { ProjectPage } from "@/components/production/project-page";

export default async function ProjectDetailPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  return (
    <Suspense>
      <ProjectPage key={projectId} projectId={decodeURIComponent(projectId)} />
    </Suspense>
  );
}
