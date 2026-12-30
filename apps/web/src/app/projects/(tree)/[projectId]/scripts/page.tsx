import { ProjectScripts } from "@/components/production/project-scripts";

export default async function ProjectScriptsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  return <ProjectScripts projectId={decodeURIComponent(projectId)} />;
}
