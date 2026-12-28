"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import type { ProjectStatus } from "@repo/shared";
import { useHierarchy, usePlace, type Place } from "@/components/hierarchy/hierarchy-context";
import { isHidden, LoadFailure } from "@/components/hierarchy/not-available";
import { RequestAccessState } from "@/components/projects/request-access-state";
import { ProjectMembersPanel } from "@/components/projects/project-members-panel";
import { Button, InlineSelect, OwnerStack, PagePanel, SkeletonRows, StatusLabel, useToast } from "@/components/ui";
import { flatButtonVariants } from "@/components/ui/button";
import { UnderlineTabs, UnderlineTabsContent, UnderlineTabsList, UnderlineTabsTrigger } from "@/components/ui/underline-tabs";
import { ProjectSharesPanel } from "@/components/video/project-shares-panel";
import { api } from "@/lib/api-client";
import { crumbHref, dueText, HIERARCHY_KEY, PROJECT_STATUS } from "@/lib/hierarchy";
import { locked, offers } from "@/lib/perm";
import { errorCopy, readOnlyReason } from "@/lib/reason-copy";
import { onReturn } from "@/lib/refetch-on-return";
import { ArchivedVideosPanel } from "./archived-videos-panel";
import { EditedSection } from "./edited-section";
import { NewVideoDialog } from "./new-video-dialog";
import { RawSection } from "./raw-section";
import { ScriptBridgeProvider } from "./script-bridge";
import { ScriptSection } from "./script-section";

/** With the board and its library, only for who opens it. */
const ProjectCanvas = dynamic(() => import("@/components/project-canvas/project-canvas"), { loading: () => <SkeletonRows /> });
const VIEW = parseAsStringLiteral(["normal", "canvas"] as const).withDefault("normal");

export type ProjectPanel = { name: "members" | "shares" | "archived"; group?: string };

const PANEL_TITLE = { members: "Members", shares: "Shares", archived: "Archived videos" };
const STATUS_OPTIONS = Object.entries(PROJECT_STATUS).map(([value, option]) => ({ value: value as ProjectStatus, ...option }));

/**
 * `/projects/[projectId]`: a header over one scrolling page, whose sections the server names.
 * The server lists its views in `tabs`; from two on a strip goes between the header and the
 * sections, which are the `Normal` view, and `?tab=canvas` is the other.
 */
export function ProjectPage({ projectId }: { projectId: string }) {
  const { push } = useToast();
  const queryClient = useQueryClient();
  const { hasTree, perm: workspacePerm } = useHierarchy();
  const [panel, setPanel] = React.useState<ProjectPanel | null>(null);
  const [planning, setPlanning] = React.useState(false);
  const [tab, setTab] = useQueryState("tab", VIEW);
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
    enabled: data !== undefined,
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

  const { project, path, people, peopleCount, sections, canManageShares } = data;
  // Someone here only through a task gets no place, and is shown nobody else (FH §13).
  const limited = path.length === 0;
  const perm = project._perm;
  const isOwner = workspacePerm?.actions.includes("view_billing") ?? false;
  const readOnly = (action: string) => (locked(perm, action) ? readOnlyReason(isOwner) : undefined);
  const due = dueText(project.dueAt);
  const description = details.data?.project.description;
  const toggle = (name: ProjectPanel["name"]) => setPanel((open) => (open?.name === name ? null : { name }));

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

  const normal = (
    <ScriptBridgeProvider projectId={projectId} enabled={sections.includes("script")}>
      {sections.includes("edited") ? <EditedSection projectId={projectId} perm={perm} canShare={canManageShares} onOpenPanel={setPanel} /> : null}
      {sections.includes("raw") ? <RawSection projectId={projectId} perm={perm} limited={limited} /> : null}
      {sections.includes("script") ? <ScriptSection projectId={projectId} /> : null}
    </ScriptBridgeProvider>
  );

  return (
    <div className="flex gap-6">
      <div className="flex min-w-0 flex-1 flex-col gap-6 pt-4">
        <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <h1 className="text-h1 break-words text-fg-strong">{project.name}</h1>
            {description ? <p className="max-w-2xl pt-1 text-body-sm text-fg-secondary">{description}</p> : null}
            <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-body-sm text-fg-secondary">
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
                  <Link
                    href={crumbHref({ nodeType: "client", id: project.client.id })}
                    className="inline-flex items-center hover:text-fg-strong pointer-coarse:min-h-11"
                  >
                    {project.client.name}
                  </Link>
                ) : (
                  <span>{project.client.name}</span>
                )
              ) : null}
              {due ? <span>{due}</span> : null}
              <OwnerStack owners={people} othersCount={peopleCount - people.length} />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!limited && offers(perm, "view_members") ? (
              <Button flat variant="ghost" aria-expanded={panel?.name === "members"} onClick={() => toggle("members")}>
                Members
              </Button>
            ) : null}
            {canManageShares ? (
              <Button flat variant="ghost" aria-expanded={panel?.name === "shares"} onClick={() => toggle("shares")}>
                Shares
              </Button>
            ) : null}
            <Link href={`/tasks?project=${encodeURIComponent(projectId)}`} className={flatButtonVariants({ variant: "ghost" })}>
              Tasks
            </Link>
            {!limited ? (
              <Link href={`/projects/${encodeURIComponent(projectId)}/storyboards`} className={flatButtonVariants({ variant: "ghost" })}>
                Storyboards
              </Link>
            ) : null}
            <Link href={`/projects/${encodeURIComponent(projectId)}/deleted`} className={flatButtonVariants({ variant: "ghost" })}>
              Recently deleted
            </Link>
            {offers(perm, "create_task") ? (
              <Button flat variant="primary" onClick={() => setPlanning(true)} disabledReason={readOnly("create_task")}>
                New video
              </Button>
            ) : null}
          </div>
        </header>
        {data.tabs.includes("canvas") ? (
          <UnderlineTabs value={tab} onValueChange={(next) => void setTab(next === "canvas" ? "canvas" : null)} className="flex min-w-0 flex-col gap-4">
            <UnderlineTabsList aria-label="Project views">
              <UnderlineTabsTrigger value="normal">Normal</UnderlineTabsTrigger>
              <UnderlineTabsTrigger value="canvas">Canvas</UnderlineTabsTrigger>
            </UnderlineTabsList>
            <UnderlineTabsContent value="normal" className="flex flex-col gap-6">
              {normal}
            </UnderlineTabsContent>
            <UnderlineTabsContent value="canvas">
              <ProjectCanvas projectId={projectId} />
            </UnderlineTabsContent>
          </UnderlineTabs>
        ) : (
          normal
        )}
      </div>
      {panel ? (
        <PagePanel title={PANEL_TITLE[panel.name]} onClose={() => setPanel(null)}>
          {panel.name === "members" ? (
            <ProjectMembersPanel projectId={projectId} perm={perm} onChanged={onMembersChanged} />
          ) : panel.name === "shares" ? (
            <ProjectSharesPanel key={panel.group ?? ""} projectId={projectId} forGroup={panel.group} />
          ) : (
            <ArchivedVideosPanel projectId={projectId} />
          )}
        </PagePanel>
      ) : null}
      {planning ? <NewVideoDialog projectId={projectId} perm={perm} onClose={() => setPlanning(false)} /> : null}
    </div>
  );
}
