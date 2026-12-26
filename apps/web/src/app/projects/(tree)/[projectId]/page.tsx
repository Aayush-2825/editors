import { Suspense } from "react";
import type { Metadata } from "next";
import { ProjectPage } from "@/components/production/project-page";

export const metadata: Metadata = { title: "Project" };

export default async function ProjectDetailPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  return (
    <Suspense>
      <ProjectPage key={projectId} projectId={decodeURIComponent(projectId)} />
    </Suspense>
  );
}
