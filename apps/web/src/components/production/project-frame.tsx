"use client";

/**
 * What every page of a project has above it (DESIGN_SYSTEM 4.4 and 6.3): one row with its title,
 * state and actions, one with its tabs, and the panels beside the page. On the canvas, whose own
 * bar is the second row, the tabs stand in the first.
 */
import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderXIcon } from "lucide-react";
import type { ProjectStatus } from "@repo/shared";
import { useHierarchy, usePlace, type Place } from "@/components/hierarchy/hierarchy-context";
import { isHidden, LoadFailure } from "@/components/hierarchy/not-available";
import { ProjectMembersPanel } from "@/components/projects/project-members-panel";
import { RequestAccessState } from "@/components/projects/request-access-state";
import { ActionMenu, Button, EmptyState, InlineSelect, MenuItem, OwnerStack, PagePanel, SkeletonRows, StatusLabel, useToast } from "@/components/ui";
import { ProjectSharesPanel } from "@/components/video/project-shares-panel";
import { api, type ProjectWorkspaceResponse } from "@/lib/api-client";
import { cn } from "@/lib/cn";
import { crumbHref, dueText, HIERARCHY_KEY, PROJECT_STATUS } from "@/lib/hierarchy";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { locked, offers } from "@/lib/perm";
import { errorCopy, readOnlyReason } from "@/lib/reason-copy";
import { onReturn } from "@/lib/refetch-on-return";
import { ArchivedVideosPanel } from "./archived-videos-panel";

export type ProjectView = "normal" | "canvas" | "storyboards" | "scripts";
export type ProjectPanel = { name: "members" | "shares" | "archived" | "details"; group?: string };

export interface ProjectContext {
  data: ProjectWorkspaceResponse;
  /** Here only through a task: no place in the tree, no people, no tabs. */
  limited: boolean;
  /** Why the workspace holds `action` back, when it does. */
  readOnly: (action: string) => string | undefined;
  openPanel: (panel: ProjectPanel) => void;
}

const PANEL_TITLE = { members: "Members", shares: "Shares", archived: "Archived videos", details: "Details" };
const STATUS_OPTIONS = Object.entries(PROJECT_STATUS).map(([value, option]) => ({ value: value as ProjectStatus, ...option }));
const TAB = "inline-flex min-h-row-flat items-center border-b-2 text-body-sm font-semibold pointer-coarse:min-h-11";

export interface ProjectFrameProps {
  projectId: string;
  view: ProjectView;
  /** Set by the project page, which changes between its two views without leaving. */
  onView?: (view: "normal" | "canvas") => void;
  /** The one primary action of the view. */
  primary?: (context: ProjectContext) => React.ReactNode;
  children: (context: ProjectContext) => React.ReactNode;
}

export function ProjectFrame({ projectId, view, onView, primary, children }: ProjectFrameProps) {
  const { push } = useToast();
  const queryClient = useQueryClient();
  const { hasTree, perm: workspacePerm } = useHierarchy();
  const [panel, setPanel] = React.useState<ProjectPanel | null>(null);
  const { data, error, refetch } = useQuery({
    queryKey: [...HIERARCHY_KEY, "project", projectId],
    queryFn: ({ signal }) => api.getProjectWorkspace(projectId, signal),
    retry: (count, reason) => !isHidden(reason) && count < 1,
    ...onReturn,
  });
  // The header's own answer has no description.
  const details = useQuery({
    queryKey: ["project", projectId],
    queryFn: () => api.getProject(projectId),
    enabled: data !== undefined && panel?.name === "details",
  });
  const tasks = useQuery({
    queryKey: ["tasks", "count", projectId],
    // The list of tasks has no total; the board counts each of its columns.
    queryFn: () => api.getKanbanBoard({ projectId, limitPerColumn: 1 }),
    enabled: data !== undefined,
    ...onReturn,
  });

  const refused = isHidden(error);
  const place = React.useMemo((): Place | undefined => {
    if (refused) return { title: "Not available" };
    if (!data) return undefined;
    const { path, project } = data;
    if (path.length === 0) return { title: project.name };
    return { path: [...path, { nodeType: "production", id: project.id, name: project.name }] };
  }, [data, refused]);
  usePlace(place);

  if (refused) return <RequestAccessState projectId={projectId} fallback="This project is not available to you." />;
  if (error && !data) return <LoadFailure error={error} onRetry={() => void refetch()} />;
  if (!data) return <SkeletonRows className="pt-4" />;

  const { project, path, people, peopleCount, canManageShares } = data;
  // Someone here only through a task gets no place, and is shown nobody else (FH §13).
  const limited = path.length === 0;
  const perm = project._perm;
  const isOwner = workspacePerm?.actions.includes("view_billing") ?? false;
  const readOnly = (action: string) => (locked(perm, action) ? readOnlyReason(isOwner) : undefined);
  const due = dueText(project.dueAt);
  const mayMembers = !limited && offers(perm, "view_members");
  const toggle = (name: ProjectPanel["name"]) => setPanel((open) => (open?.name === name ? null : { name }));
  const base = `/projects/${encodeURIComponent(projectId)}`;
  const isBoard = view === "canvas" && data.tabs.includes("canvas");
  const context: ProjectContext = { data, limited, readOnly, openPanel: setPanel };

  const setStatus = async (status: ProjectStatus) => {
    try {
      await api.updateProject(projectId, { status });
    } catch (reason) {
      push({ message: errorCopy(reason, "Could not change the status."), tone: "urgent" });
    }
    void queryClient.invalidateQueries({ queryKey: HIERARCHY_KEY });
  };
  const onMembersChanged = () => {
    void refetch();
    // Who can be given raw items, and who still has them.
    void queryClient.invalidateQueries({ queryKey: ["raw", projectId] });
  };

  const tabs: { id: ProjectView; label: string; href: string }[] = limited
    ? []
    : [
        { id: "normal", label: "Normal", href: base },
        ...(data.tabs.includes("canvas") ? [{ id: "canvas" as const, label: "Canvas", href: `${base}?tab=canvas` }] : []),
        { id: "storyboards", label: "Storyboards", href: `${base}/storyboards` },
        { id: "scripts", label: "Scripts", href: `${base}/scripts` },
      ];
  const tabList =
    tabs.length > 0 ? (
      <nav aria-label="Project views" className="min-w-0 overflow-x-auto">
        <ul className="flex gap-4">
          {tabs.map(({ id, label, href }) => (
            <li key={id}>
              <Link
                href={href}
                aria-current={id === view ? "page" : undefined}
                onClick={
                  onView && (id === "normal" || id === "canvas")
                    ? (event) => {
                        // A new tab or window is still the browser's to open.
                        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
                        event.preventDefault();
                        onView(id);
                      }
                    : undefined
                }
                className={cn(TAB, "-outline-offset-2", id === view ? "border-accent-text text-fg-strong" : "border-transparent text-fg-secondary hover:text-fg-strong")}
              >
                {label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    ) : null;
  const count = tasks.data && Object.values(tasks.data.columns).reduce((sum, column) => sum + column.totalCount, 0);
  const tasksLink = (
    <Link
      href={`/tasks?project=${encodeURIComponent(projectId)}`}
      className="inline-flex min-h-row-flat shrink-0 items-center gap-1 text-body-sm font-semibold text-fg-secondary hover:text-fg-strong pointer-coarse:min-h-11"
    >
      {count === undefined ? "Tasks" : `Tasks ${count}`}
      <span aria-hidden="true">→</span>
    </Link>
  );
  const title = (
    <h1 title={isBoard ? project.name : undefined} className={cn("text-h1 min-w-0 break-words text-fg-strong max-sm:flex-1", isBoard && "lg:min-w-24 lg:truncate")}>
      {project.name}
    </h1>
  );
  // The board's header is one row from 1024px: below 1280px Details and Share go under More to fit it.
  const button = isBoard ? "max-sm:hidden lg:max-xl:hidden" : "max-sm:hidden";
  const item = isBoard ? "sm:hidden lg:max-xl:flex" : "sm:hidden";
  const actions = (
    <div className="ml-auto flex shrink-0 items-center gap-2">
      <Button flat variant="ghost" className={button} aria-expanded={panel?.name === "details"} onClick={() => toggle("details")}>
        Details
      </Button>
      {canManageShares ? (
        <Button flat variant="secondary" className={button} aria-expanded={panel?.name === "shares"} onClick={() => toggle("shares")}>
          Share
        </Button>
      ) : null}
      {primary?.(context)}
      <ActionMenu title="this project">
        <MenuItem className={item} onSelect={() => toggle("details")}>
          Details
        </MenuItem>
        {canManageShares ? (
          <MenuItem className={item} onSelect={() => toggle("shares")}>
            Share
          </MenuItem>
        ) : null}
        {mayMembers ? <MenuItem onSelect={() => toggle("members")}>Members</MenuItem> : null}
        <MenuItem asChild>
          <Link href={`${base}/deleted`}>Recently deleted</Link>
        </MenuItem>
      </ActionMenu>
    </div>
  );

  return (
    <div className="flex gap-6">
      <div className="flex min-w-0 flex-1 flex-col gap-4 pt-4">
        {isBoard ? (
          <header className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-subtle lg:flex-nowrap">
            {title}
            <div className="flex min-w-0 items-center gap-4 max-lg:order-last max-lg:w-full lg:shrink-[0.01]">
              {tabList}
              {tasksLink}
            </div>
            {actions}
          </header>
        ) : (
          <header className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              {title}
              {/* Below 640px a caption line of its own, under the title and the actions. */}
              <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-1 text-body-sm text-fg-secondary max-sm:order-last max-sm:w-full">
                {offers(perm, "update") ? (
                  <span className="-ml-1">
                    <InlineSelect
                      label="Project status"
                      value={project.status}
                      options={STATUS_OPTIONS}
                      onChange={(status) => void setStatus(status)}
                      disabledReason={readOnly("update")}
                    />
                  </span>
                ) : (
                  <StatusLabel {...PROJECT_STATUS[project.status]} />
                )}
                {project.client ? (
                  hasTree && path.length > 0 ? (
                    <Link href={crumbHref({ nodeType: "client", id: project.client.id })} className="inline-flex items-center hover:text-fg-strong pointer-coarse:min-h-11">
                      {project.client.name}
                    </Link>
                  ) : (
                    <span>{project.client.name}</span>
                  )
                ) : null}
                {due ? <span>{due}</span> : null}
                {/* On a phone the people are under More, so that they take no row of their own. */}
                <span className="max-sm:hidden">
                  <OwnerStack
                    owners={people}
                    othersCount={peopleCount - people.length}
                    onPress={mayMembers ? () => toggle("members") : undefined}
                    pressLabel="Members"
                  />
                </span>
              </div>
              {actions}
            </div>
            <div className="flex items-end justify-between gap-4 border-b border-subtle">
              {tabList ?? <span />}
              {tasksLink}
            </div>
          </header>
        )}
        {limited && (view === "storyboards" || view === "scripts") ? (
          <EmptyState flat icon={<FolderXIcon strokeWidth={ICON_STROKE} />} message="This page is not available to you." />
        ) : (
          children(context)
        )}
      </div>
      {panel ? (
        <PagePanel title={PANEL_TITLE[panel.name]} onClose={() => setPanel(null)}>
          {panel.name === "members" ? (
            <ProjectMembersPanel projectId={projectId} perm={perm} onChanged={onMembersChanged} />
          ) : panel.name === "shares" ? (
            <ProjectSharesPanel key={panel.group ?? ""} projectId={projectId} forGroup={panel.group} />
          ) : panel.name === "archived" ? (
            <ArchivedVideosPanel projectId={projectId} />
          ) : (
            <dl className="flex flex-col gap-3 text-body-sm">
              {[
                ["Status", PROJECT_STATUS[project.status].label],
                ["Client", project.client?.name],
                ["Due", due],
                ["Description", details.data?.project.description],
              ].map(([term, value]) =>
                value ? (
                  <div key={term}>
                    <dt className="text-caption text-fg-muted">{term}</dt>
                    <dd className="break-words text-fg-primary">{value}</dd>
                  </div>
                ) : null,
              )}
            </dl>
          )}
        </PagePanel>
      ) : null}
    </div>
  );
}
