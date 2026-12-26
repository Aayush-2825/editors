"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import { DownloadIcon } from "lucide-react";
import type { TaskPriority } from "@repo/shared";
import { isHidden, LoadProblem } from "@/components/hierarchy/not-available";
import { RequestAccessState } from "@/components/projects/request-access-state";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import {
  Button,
  ErrorState,
  FilterBar,
  InlineSelect,
  Input,
  PageHeader,
  SkeletonRows,
  UnderlineTabs,
  UnderlineTabsContent,
  UnderlineTabsList,
  UnderlineTabsTrigger,
} from "@/components/ui";
import { flatButtonVariants } from "@/components/ui/button";
import { api, type WorkspaceMemberRow, type WorkspaceTaskRow } from "@/lib/api-client";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { locked, offers } from "@/lib/perm";
import { readOnlyReason } from "@/lib/reason-copy";
import { fetchAllMembers, fetchAllProjects, MEMBERS_CUT, PROJECTS_CUT } from "@/lib/use-cursor-list";
import { useStudioOnly } from "@/lib/use-studio-only";
import { useLens } from "@/lib/use-view-preference";
import { NewTaskDialog, PRIORITIES } from "./new-task-dialog";
import type { Place } from "./board-places";
import { isReopening, refusalOf } from "./board-rules";
import { ReopenDialog } from "./reopen-dialog";
import { TaskBoard } from "./task-board";
import { TaskInspector } from "./task-inspector";
import { TaskList } from "./task-list";
import { useTasks } from "./use-tasks";

const URL_STATE = {
  view: parseAsStringLiteral(["board", "list"]),
  project: parseAsString,
  priority: parseAsStringLiteral(PRIORITIES.map(({ value }) => value)),
  assignee: parseAsString,
  task: parseAsString,
};
const ALL = "all";
const NOBODY: WorkspaceMemberRow[] = [];

/** `/tasks`: the board and the list of tasks, of one project or of all that this person has. */
export function TasksPage() {
  const { workspace, isStudio, hasFailed, retry } = useStudioOnly();
  const isOwner = workspace?._perm?.actions.includes("view_billing") ?? false;
  if (hasFailed) {
    return (
      <AppStudioFrame mode="tenant" workspaceName="Studio" breadcrumbs={[{ label: "Tasks" }]} pageTitle="Tasks">
        <ErrorState flat message="Could not load the tasks." onRetry={retry} />
      </AppStudioFrame>
    );
  }
  return isStudio ? <Tasks isOwner={isOwner} /> : null;
}

function Tasks({ isOwner }: { isOwner: boolean }) {
  const [url, setUrl] = useQueryStates(URL_STATE);
  const { project, priority, assignee } = url;
  const { lens: view, isReady, setLens } = useLens("tasks", url.view, (next) => void setUrl({ view: next }), "board");
  const [search, setSearch] = React.useState("");
  const words = React.useDeferredValue(search.trim());
  /** The column it goes into; empty for the usual one. */
  const [adding, setAdding] = React.useState<{ statusId?: string } | null>(null);
  /** A delivered task that was moved back, until it is said why. */
  const [reopening, setReopening] = React.useState<{ task: WorkspaceTaskRow; place: Place } | null>(null);
  const tasks = useTasks(
    isReady ? view : null,
    {
      ...(project ? { projectId: project } : {}),
      ...(priority ? { priority } : {}),
      ...(assignee ? { assigneeId: assignee } : {}),
      ...(words ? { search: words } : {}),
    },
    url.task,
  );
  const { board, list } = tasks;

  const projects = useQuery({ queryKey: ["projects", "all"], queryFn: () => fetchAllProjects() });
  const canSeeTeam = projects.data?.first._perm?.actions.includes("view_team") ?? false;
  const members = useQuery({ queryKey: ["members", "all"], queryFn: fetchAllMembers, enabled: canSeeTeam });
  const people = React.useMemo(
    () => members.data?.items.filter((member) => member.role !== "client_reviewer") ?? NOBODY,
    [members.data],
  );
  // What may be made in it, and its name when it is not among those listed.
  const chosen = useQuery({ queryKey: ["project", project], queryFn: () => api.getProject(project!), enabled: project !== null });
  const perm = project ? chosen.data?.project._perm : undefined;
  const canCreate = offers(perm, "create_task");
  const createLocked = locked(perm, "create_task") ? readOnlyReason(isOwner) : undefined;

  const projectOptions = (projects.data?.items ?? []).map(({ id, name }) => ({ value: id, label: name }));
  if (project && chosen.data && !projectOptions.some(({ value }) => value === project)) {
    projectOptions.unshift({ value: project, label: chosen.data.project.name });
  }
  const error = view === "board" ? (board.data ? null : board.error) : list.first ? null : list.error;
  const close = () => void setUrl({ task: null });

  const content = error ? (
    project && isHidden(error) ? (
      <RequestAccessState projectId={project} fallback="This project is not available to you." />
    ) : (
      <LoadProblem error={error} onRetry={() => void tasks.refresh()} />
    )
  ) : view === "board" ? (
    board.data ? (
      <TaskBoard
        board={board.data}
        selectedTaskId={url.task}
        movingId={tasks.movingId}
        awayId={reopening?.task.id ?? tasks.movingId}
        readOnly={readOnlyReason(isOwner)}
        showProjectName={project === null}
        onSelectTask={(task) => void setUrl({ task: task.id })}
        readingId={tasks.readingId}
        onLoadMore={(statusId) => void tasks.loadMore(statusId)}
        onMove={(task, place) => {
          if (isReopening(task, place.status) && !refusalOf(task, place.status)) setReopening({ task, place });
          else void tasks.move(task, place);
        }}
        onAddInColumn={canCreate && !createLocked ? (statusId) => setAdding({ statusId }) : undefined}
      />
    ) : (
      <SkeletonRows />
    )
  ) : list.loading ? (
    <SkeletonRows />
  ) : (
    <TaskList
      tasks={list.items}
      selectedTaskId={url.task}
      isFiltered={project !== null || priority !== null || assignee !== null || words !== ""}
      showProjectName={project === null}
      onSelectTask={(task) => void setUrl({ task: task.id })}
      loadingMore={list.loadingMore}
      onLoadMore={list.hasMore ? list.loadMore : undefined}
    />
  );

  return (
    <AppStudioFrame
      mode="tenant"
      workspaceName="Studio"
      breadcrumbs={[{ label: "Tasks" }]}
      pageTitle="Tasks"
      onInspectorClose={close}
      inspector={
        tasks.open ? (
          <TaskInspector
            key={tasks.open.id}
            task={tasks.open}
            statuses={tasks.statuses}
            people={people}
            readOnly={readOnlyReason(isOwner)}
            onClose={close}
            onUpdate={(patch) => tasks.update(tasks.open!, patch)}
            onDelete={async () => {
              if (await tasks.remove(tasks.open!.id)) close();
            }}
          />
        ) : tasks.isOpenMissing ? (
          <div className="flex flex-col items-start gap-3 p-4 text-body-sm text-fg-secondary">
            <p>This task is not here. It may be deleted, or not shared with you.</p>
            <Button flat variant="ghost" onClick={close}>
              Close
            </Button>
          </div>
        ) : undefined
      }
    >
      <div className="flex min-w-0 flex-col gap-6 pt-4">
        <PageHeader
          flat
          title="Tasks"
          primaryAction={
            canCreate ? { label: "New task", onClick: () => setAdding({}), disabledReason: createLocked } : undefined
          }
        />
        <UnderlineTabs
          value={view}
          onValueChange={(next) => setLens(next === "list" ? "list" : "board")}
          className="flex min-w-0 flex-col gap-3"
        >
          <UnderlineTabsList aria-label="View">
            <UnderlineTabsTrigger value="board">Board</UnderlineTabsTrigger>
            <UnderlineTabsTrigger value="list">List</UnderlineTabsTrigger>
          </UnderlineTabsList>
          <FilterBar className="max-sm:grid max-sm:grid-cols-2">
            <div className="col-span-2 w-full sm:w-64">
              <Input
                flat
                type="search"
                aria-label="Search tasks"
                placeholder="Search tasks"
                maxLength={120}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
            <InlineSelect
              field
              label="Project"
              value={project ?? ALL}
              placeholder="Another project"
              options={[{ value: ALL, label: "All projects" }, ...projectOptions]}
              onChange={(id) => void setUrl({ project: id === ALL ? null : id, task: null })}
            />
            <InlineSelect<TaskPriority | typeof ALL>
              field
              label="Priority"
              value={priority ?? ALL}
              options={[{ value: ALL, label: "All priorities" }, ...PRIORITIES]}
              onChange={(value) => void setUrl({ priority: value === ALL ? null : value })}
            />
            {people.length > 0 ? (
              <InlineSelect
                field
                label="Assignee"
                value={assignee ?? ALL}
                placeholder="Someone else"
                options={[{ value: ALL, label: "All assignees" }, ...people.map(({ userId, name }) => ({ value: userId, label: name }))]}
                onChange={(id) => void setUrl({ assignee: id === ALL ? null : id })}
              />
            ) : null}
            <a href={api.getTasksCsvUrl(project ?? undefined)} className={flatButtonVariants({ variant: "secondary" })}>
              <DownloadIcon aria-hidden="true" className="size-4" strokeWidth={ICON_STROKE} />
              Export CSV
            </a>
          </FilterBar>
          {projects.data?.truncated ? <p className="text-caption text-fg-muted">{PROJECTS_CUT}</p> : null}
          {members.data?.truncated ? <p className="text-caption text-fg-muted">{MEMBERS_CUT}</p> : null}
          <UnderlineTabsContent value={view} className="min-w-0">
            {content}
          </UnderlineTabsContent>
        </UnderlineTabs>
      </div>
      {reopening ? (
        <ReopenDialog
          title={reopening.task.title}
          to={reopening.place.status.label}
          isMoving={tasks.movingId === reopening.task.id}
          onReopen={async (reason) => {
            const refusal = await tasks.reopen(reopening.task, reopening.place, reason);
            // Another try is for the card as it is now, which is what the board shows behind the dialog.
            if (refusal !== null) setReopening((open) => open && (tasks.asItIs(open) ?? open));
            return refusal;
          }}
          onClose={() => setReopening(null)}
        />
      ) : null}
      {adding && project ? (
        <NewTaskDialog
          projectId={project}
          statuses={tasks.statuses}
          statusId={adding.statusId}
          people={perm?.actions.includes("assign") ? people : NOBODY}
          onCreated={tasks.refresh}
          onClose={() => setAdding(null)}
        />
      ) : null}
    </AppStudioFrame>
  );
}
