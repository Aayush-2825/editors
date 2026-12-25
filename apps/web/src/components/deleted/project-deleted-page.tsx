"use client";

import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { PURGE_AFTER_DAYS } from "@repo/shared";
import { useHierarchy, usePlace, type Place } from "@/components/hierarchy/hierarchy-context";
import { isHidden, LoadFailure } from "@/components/hierarchy/not-available";
import { SkeletonRows } from "@/components/ui";
import { api } from "@/lib/api-client";
import { crumbHref, HIERARCHY_KEY } from "@/lib/hierarchy";
import { isLocked, offers } from "@/lib/perm";
import { readOnlyReason } from "@/lib/reason-copy";
import { DeletedList } from "./deleted-list";

/** `/projects/[projectId]/deleted`: the videos, versions and raw items that were deleted from it. */
export function ProjectDeletedPage({ projectId }: { projectId: string }) {
  const { perm: workspacePerm } = useHierarchy();
  // The question of the project's own page, so coming from there asks nothing.
  const { data, error, refetch } = useQuery({
    queryKey: [...HIERARCHY_KEY, "project", projectId],
    queryFn: ({ signal }) => api.getProjectWorkspace(projectId, signal),
    retry: (count, reason) => !isHidden(reason) && count < 1,
  });
  const place = React.useMemo((): Place | undefined => {
    if (!data) return undefined;
    const { path, project } = data;
    return path.length === 0 ? { title: project.name } : { path: [...path, { nodeType: "production", id: project.id, name: project.name }] };
  }, [data]);
  usePlace(place);

  if (error && (!data || isHidden(error))) return <LoadFailure error={error} onRetry={() => void refetch()} />;
  if (!data) return <SkeletonRows className="pt-4" />;

  const { project } = data;
  const isReadOnly = isLocked(project._perm) || isLocked(workspacePerm);
  return (
    <div className="flex flex-col gap-6 pt-4">
      <header className="min-w-0">
        <Link
          href={crumbHref({ nodeType: "production", id: project.id })}
          className="inline-flex max-w-full items-center text-body-sm text-fg-secondary hover:text-fg-strong pointer-coarse:min-h-11"
        >
          <span className="truncate">{project.name}</span>
        </Link>
        <h1 className="text-h1 text-fg-strong">Recently deleted</h1>
        <p className="max-w-2xl pt-1 text-body-sm text-fg-secondary">
          Deleted videos, versions and raw files are kept for {PURGE_AFTER_DAYS} days.
          {offers(workspacePerm, "manage_projects") ? null : " Only what you deleted is listed."}
        </p>
      </header>
      <DeletedList
        projectId={projectId}
        readOnly={isReadOnly ? readOnlyReason(workspacePerm?.actions.includes("view_billing") ?? false) : undefined}
      />
    </div>
  );
}
