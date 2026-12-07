import { ProjectWorkspaceClient } from "@/components/projects/project-workspace-client";

export default async function ProjectDetailPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  return <ProjectWorkspaceClient projectId={projectId} />;
}
