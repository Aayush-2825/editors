"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { Checkbox, ErrorState, SkeletonRows } from "@/components/ui";
import { fetchAllProjects, PROJECTS_CUT } from "@/lib/use-cursor-list";

export interface ProjectPickerProps {
  /** Only this client's projects can be given to their reviewer. */
  clientId: string;
  value: readonly string[];
  onChange: (projectIds: string[]) => void;
}

/** Which projects of a client their reviewer sees in the portal. None is nothing at all. */
export function ProjectPicker({ clientId, value, onChange }: ProjectPickerProps) {
  const projects = useQuery({ queryKey: ["projects", "all"], queryFn: () => fetchAllProjects() });
  const ofClient = projects.data?.items.filter((project) => project.clientId === clientId) ?? [];
  const toggle = (id: string, isChosen: boolean) =>
    onChange(isChosen ? [...value, id] : value.filter((projectId) => projectId !== id));

  return (
    <fieldset className="flex min-w-0 flex-col gap-1">
      <legend className="text-body-sm font-semibold text-fg-primary">Projects</legend>
      {projects.error ? (
        <ErrorState flat message="Could not load the projects." onRetry={() => void projects.refetch()} />
      ) : projects.isPending ? (
        <SkeletonRows rows={2} />
      ) : ofClient.length === 0 ? (
        <p className="text-body-sm text-fg-secondary">This client has no project yet.</p>
      ) : (
        <ul className="max-h-48 divide-y divide-subtle overflow-y-auto border-y border-subtle">
          {ofClient.map((project) => (
            <li key={project.id}>
              <label className="flex min-h-row-flat items-center gap-3 px-2 text-body-sm text-fg-primary pointer-coarse:min-h-11">
                <Checkbox
                  aria-label={project.name}
                  checked={value.includes(project.id)}
                  onCheckedChange={(checked) => toggle(project.id, checked === true)}
                />
                <span className="min-w-0 truncate">{project.name}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {projects.data?.truncated ? <p className="text-caption text-fg-muted">{PROJECTS_CUT}</p> : null}
      <p className="text-caption text-fg-muted">Without a project, this person sees nothing in the portal.</p>
    </fieldset>
  );
}
