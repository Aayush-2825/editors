import { ProjectsShell } from "@/components/hierarchy/projects-shell";

export default function ProjectsLayout({ children }: { children: React.ReactNode }) {
  return <ProjectsShell>{children}</ProjectsShell>;
}
