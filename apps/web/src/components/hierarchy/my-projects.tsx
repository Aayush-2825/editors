"use client";

import * as React from "react";
import { ClapperboardIcon } from "lucide-react";
import type { ProjectStatus } from "@repo/shared";
import { Button, EmptyState, FilterBar, InlineSelect, Input, LoadMore, Row, RowList, Section, SkeletonRows, StatusLabel, useToast } from "@/components/ui";
import { api, type WorkspaceProjectRow } from "@/lib/api-client";
import { crumbHref, dueText, plural, PROJECT_STATUS } from "@/lib/hierarchy";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { errorCopy, readOnlyReason } from "@/lib/reason-copy";
import { locked, offers } from "@/lib/perm";
import { useCursorList } from "@/lib/use-cursor-list";
import { useHierarchy } from "./hierarchy-context";
import { LoadFailure } from "./not-available";

const projectsOf = (page: { projects: WorkspaceProjectRow[] }) => page.projects;
const STATUSES = Object.entries(PROJECT_STATUS).map(([value, { label }]) => ({ value: value as ProjectStatus, label }));

/**
 * The projects of a person as one flat list (`GET /projects`). For someone who works on
 * single tasks it is all that `/projects` has: it names no folder and no other project.
 */
export function MyProjects() {
  const isOwner = useHierarchy().perm?.actions.includes("view_billing") ?? false;
  const { push } = useToast();
  const [search, setSearch] = React.useState("");
  const [status, setStatus] = React.useState<ProjectStatus | "all">("all");
  const [chosenScope, setScope] = React.useState<"mine" | "all" | null>(null);
  const [claiming, setClaiming] = React.useState<string | null>(null);
  const list = useCursorList({
    queryKey: ["projects"],
    fetchPage: (cursor: string | undefined, signal: AbortSignal) => api.listProjects(undefined, { cursor }, signal),
    itemsOf: projectsOf,
  });
  const { items, first } = list;

  if (list.error && !first) return <LoadFailure error={list.error} onRetry={() => void list.reload()} />;
  if (list.loading) return <SkeletonRows />;

  const canClaim = offers(first?._perm, "claim_project");
  const claimLocked = locked(first?._perm, "claim_project") ? readOnlyReason(isOwner) : undefined;
  const others = items.some((project) => !project.isAssignedToMe);
  const scope = others ? (chosenScope ?? (items.some((project) => project.isAssignedToMe) ? "mine" : "all")) : "all";
  const words = search.trim().toLowerCase();
  const shown = items.filter(
    (project) =>
      (scope === "all" || project.isAssignedToMe) &&
      (status === "all" || project.status === status) &&
      [project.name, project.clientName, project.clientCompany].some((text) => text?.toLowerCase().includes(words)),
  );
  const open = canClaim ? items.filter((project) => project.status === "active" && !project.isAssignedToMe) : [];

  const claim = async (project: WorkspaceProjectRow) => {
    setClaiming(project.id);
    try {
      await api.claimProject(project.id);
      push({ message: "The project is yours now.", tone: "success" });
    } catch (error) {
      push({ message: errorCopy(error, "Could not claim project."), tone: "urgent" });
    } finally {
      setClaiming(null);
      void list.reload();
    }
  };

  if (items.length === 0) {
    return (
      <EmptyState
        flat
        icon={<ClapperboardIcon strokeWidth={ICON_STROKE} />}
        message={
          first?._perm?.actions.includes("manage_projects")
            ? "No projects yet."
            : "No projects yet. Ask a manager to add you, or open the link they sent you to request access."
        }
      />
    );
  }

  const row = (project: WorkspaceProjectRow, trailing?: React.ReactNode) => (
    <Row
      key={project.id}
      title={project.name}
      href={crumbHref({ nodeType: "production", id: project.id })}
      leading={<ClapperboardIcon strokeWidth={ICON_STROKE} />}
      meta={
        <span className="flex items-center gap-4">
          <span className="w-36 truncate max-lg:hidden">{project.clientCompany ?? project.clientName}</span>
          <StatusLabel {...PROJECT_STATUS[project.status]} className="md:w-24" />
          <span className="w-28 max-md:hidden">{dueText(project.dueAt)}</span>
          <span className="w-36 text-right tabular-nums max-md:hidden">
            {project.totalTasks === 0 ? "No tasks" : `${project.openTasks} of ${plural(project.totalTasks, "task")} open`}
          </span>
        </span>
      }
      trailing={trailing}
    />
  );

  return (
    <div className="flex flex-col gap-3">
      <FilterBar className="max-sm:grid max-sm:grid-cols-2">
        <div className="col-span-2 w-full sm:w-64">
          <Input
            flat
            type="search"
            aria-label="Search projects"
            placeholder="Search projects or clients"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <InlineSelect
          field
          label="Status"
          value={status}
          onChange={setStatus}
          options={[{ value: "all" as const, label: "All statuses" }, ...STATUSES]}
        />
        {others ? (
          <InlineSelect
            field
            label="Whose"
            value={scope}
            onChange={setScope}
            options={[
              { value: "mine", label: "Assigned to me" },
              { value: "all", label: "All projects" },
            ]}
          />
        ) : null}
      </FilterBar>
      {shown.length === 0 ? (
        <p className="py-4 text-body-sm text-fg-secondary">No projects match.</p>
      ) : (
        <RowList aria-label="My projects">{shown.map((project) => row(project))}</RowList>
      )}
      {list.hasMore ? (
        <>
          <p className="text-center text-caption text-fg-muted">Search and filters cover the projects loaded so far.</p>
          <LoadMore flat loading={list.loadingMore} onClick={list.loadMore} />
        </>
      ) : null}
      {open.length > 0 ? (
        <Section title="Available to claim" count={open.length} divided>
          <RowList aria-label="Available to claim">
            {open.map((project) =>
              row(
                project,
                <Button
                  flat
                  variant="ghost"
                  size="sm"
                  aria-label={`Claim ${project.name}`}
                  loading={claiming === project.id}
                  disabledReason={claimLocked}
                  onClick={() => void claim(project)}
                >
                  Claim
                </Button>,
              ),
            )}
          </RowList>
        </Section>
      ) : null}
    </div>
  );
}
