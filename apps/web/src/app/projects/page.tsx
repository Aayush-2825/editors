import { Suspense } from "react";
import { ProjectsDirectoryClient } from "@/components/projects/projects-directory-client";

export default function ProjectsPage() {
  // The directory reads `?new=1` (the rail's "+ New"), which needs a Suspense boundary.
  return (
    <Suspense>
      <ProjectsDirectoryClient />
    </Suspense>
  );
}
