"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowLeftIcon,
  CalendarIcon,
  DownloadIcon,
  PlusIcon,
  SearchIcon,
  UsersIcon,
} from "lucide-react";
import type { TaskPriority } from "@repo/shared";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  RenderBar,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tabs,
  TabsList,
  TabsTrigger,
  toast,
} from "@repo/ui";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { ProjectMembersPanel } from "@/components/projects/project-members-panel";
import { RequestAccessState } from "@/components/projects/request-access-state";
import { TaskInspectorPanel } from "@/components/projects/task-inspector-panel";
import {
  formatTaskDate,
  TaskKanbanBoard,
  TaskListView,
} from "@/components/projects/task-views";
import { taskMoveErrorMessage } from "@/components/projects/task-move-errors";
import { ProjectSharesPanel } from "@/components/video/project-shares-panel";
import { ProjectVideosPanel } from "@/components/video/project-videos-panel";
import {
  api,
  ApiClientError,
  type KanbanBoardResponse,
  type WorkflowStatusRow,
  type WorkspaceCurrentResponse,
  type WorkspaceMemberRow,
  type WorkspaceProjectRow,
  type WorkspaceTaskRow,
} from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";
import { fetchAllMembers, MEMBERS_CUT } from "@/lib/use-cursor-list";

export function ProjectWorkspaceClient({ projectId }: { projectId: string }) {
  const [workspace, setWorkspace] = React.useState<WorkspaceCurrentResponse | null>(
    null,
  );
  const [project, setProject] = React.useState<WorkspaceProjectRow | null>(null);
  const [statuses, setStatuses] = React.useState<WorkflowStatusRow[]>([]);
  const [members, setMembers] = React.useState<WorkspaceMemberRow[]>([]);
  const [membersCut, setMembersCut] = React.useState(false);
  /** What the server says may be done in this workspace (Invariant 11). */
  const [workspaceActions, setWorkspaceActions] = React.useState<string[]>([]);
  const [board, setBoard] = React.useState<KanbanBoardResponse | null>(null);
  const [listTasks, setListTasks] = React.useState<WorkspaceTaskRow[]>([]);
  const [listCursor, setListCursor] = React.useState<string | null>(null);
  const [listHasMore, setListHasMore] = React.useState(false);

  const [viewMode, setViewMode] = React.useState<
    "kanban" | "list" | "videos" | "shares"
  >("kanban");
  const [membersOpen, setMembersOpen] = React.useState(false);
  const [searchQuery, setSearchQuery] = React.useState("");
  const [priorityFilter, setPriorityFilter] = React.useState<"all" | TaskPriority>(
    "all",
  );
  const [assigneeFilter, setAssigneeFilter] = React.useState<string>("all");

  const [selectedTask, setSelectedTask] = React.useState<WorkspaceTaskRow | null>(
    null,
  );
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [noAccess, setNoAccess] = React.useState(false);

  const [createOpen, setCreateOpen] = React.useState(false);
  const [newTitle, setNewTitle] = React.useState("");
  const [newDescription, setNewDescription] = React.useState("");
  const [newPriority, setNewPriority] = React.useState<TaskPriority>("medium");
  const [newStatusId, setNewStatusId] = React.useState<string>("");
  const [newAssigneeId, setNewAssigneeId] = React.useState<string>("unassigned");
  const [newDueDate, setNewDueDate] = React.useState("");
  const [creating, setCreating] = React.useState(false);

  const loadData = React.useCallback(async () => {
    setError(null);
    try {
      const [ws, projRes] = await Promise.all([
        api.getCurrentWorkspace(),
        api.getProject(projectId),
      ]);
      setWorkspace(ws);
      setProject(projRes.project);
      setStatuses(projRes.statuses);
      setWorkspaceActions(projRes._perm?.actions ?? []);

      if (!newStatusId && projRes.statuses.length > 0) {
        const def =
          projRes.statuses.find((s) => s.isDefault) ?? projRes.statuses[0];
        if (def) setNewStatusId(def.id);
      }

      if (projRes._perm?.actions.includes("view_team")) {
        const membersRes = await fetchAllMembers();
        setMembers(membersRes.items);
        setMembersCut(membersRes.truncated);
      }

      const filterParams = {
        projectId,
        priority: priorityFilter === "all" ? undefined : priorityFilter,
        assigneeId: assigneeFilter === "all" ? undefined : assigneeFilter,
        search: searchQuery.trim() || undefined,
      };

      const [kanbanRes, listRes] = await Promise.all([
        api.getKanbanBoard(filterParams),
        api.listTasks({ ...filterParams, limit: 50 }),
      ]);

      setBoard(kanbanRes);
      setListTasks(listRes.tasks);
      setListCursor(listRes.nextCursor);
      setListHasMore(listRes.hasMore);
    } catch (err) {
      setError(
        errorCopy(err, "Could not load project."),
      );
    } finally {
      setLoading(false);
    }
  }, [assigneeFilter, newStatusId, priorityFilter, projectId, searchQuery]);

  React.useEffect(() => {
    let active = true;
    const filterParams = {
      projectId,
      priority: priorityFilter === "all" ? undefined : priorityFilter,
      assigneeId: assigneeFilter === "all" ? undefined : assigneeFilter,
      search: searchQuery.trim() || undefined,
    };

    Promise.all([
      api.getCurrentWorkspace(),
      api.getProject(projectId),
      api.getKanbanBoard(filterParams),
      api.listTasks({ ...filterParams, limit: 50 }),
    ])
      .then(async ([ws, projRes, kanbanRes, listRes]) => {
        if (!active) return;
        setWorkspace(ws);
        setProject(projRes.project);
        setStatuses(projRes.statuses);
        setWorkspaceActions(projRes._perm?.actions ?? []);
        setBoard(kanbanRes);
        setListTasks(listRes.tasks);
        setListCursor(listRes.nextCursor);
        setListHasMore(listRes.hasMore);

        if (!newStatusId && projRes.statuses.length > 0) {
          const def =
            projRes.statuses.find((s) => s.isDefault) ?? projRes.statuses[0];
          if (def) setNewStatusId(def.id);
        }

        if (projRes._perm?.actions.includes("view_team")) {
          const membersRes = await fetchAllMembers();
          if (active) {
            setMembers(membersRes.items);
            setMembersCut(membersRes.truncated);
          }
        }
      })
      .catch((err) => {
        if (!active) return;
        setNoAccess(err instanceof ApiClientError && (err.status === 403 || err.status === 404));
        setError(
          errorCopy(err, "Could not load project."),
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [assigneeFilter, newStatusId, priorityFilter, projectId, searchQuery]);

  const projectActions = project?._perm?.actions ?? [];
  const canCreateTask = projectActions.includes("create_task");
  const canAssign = projectActions.includes("assign");
  const canSeeTeam = workspaceActions.includes("view_team");

  const handleLoadMoreList = async () => {
    if (!listCursor || !listHasMore) return;
    try {
      const res = await api.listTasks({
        projectId,
        priority: priorityFilter === "all" ? undefined : priorityFilter,
        assigneeId: assigneeFilter === "all" ? undefined : assigneeFilter,
        search: searchQuery.trim() || undefined,
        cursor: listCursor,
        limit: 50,
      });
      setListTasks((prev) => [...prev, ...res.tasks]);
      setListCursor(res.nextCursor);
      setListHasMore(res.hasMore);
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not load more tasks."),
      );
    }
  };

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || creating) return;
    setCreating(true);
    try {
      await api.createTask({
        projectId,
        title: newTitle.trim(),
        description: newDescription.trim() || null,
        statusId: newStatusId || undefined,
        assigneeId: newAssigneeId === "unassigned" ? null : newAssigneeId,
        priority: newPriority,
        dueAt: newDueDate
          ? new Date(`${newDueDate}T23:59:59Z`).toISOString()
          : null,
      });
      toast.success("Task created.");
      setNewTitle("");
      setNewDescription("");
      setNewDueDate("");
      setCreateOpen(false);
      await loadData();
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not create task."),
      );
    } finally {
      setCreating(false);
    }
  };

  const findBoardTask = (taskId: string): WorkspaceTaskRow | null => {
    if (!board) return null;
    for (const col of Object.values(board.columns)) {
      const found = col.tasks.find((t) => t.id === taskId);
      if (found) return found;
    }
    return null;
  };

  const handleMoveTask = async (taskId: string, targetStatusId: string) => {
    if (!board) return;

    let sourceStatusId: string | null = null;
    let movingTask: WorkspaceTaskRow | null = null;
    for (const [colId, col] of Object.entries(board.columns)) {
      const found = col.tasks.find((t) => t.id === taskId);
      if (found) {
        sourceStatusId = colId;
        movingTask = found;
        break;
      }
    }

    if (!movingTask?._perm?.actions.includes("update") || !sourceStatusId || sourceStatusId === targetStatusId) {
      return;
    }

    const previousBoard = board;
    const targetStatus = statuses.find((s) => s.id === targetStatusId);
    if (!targetStatus) return;

    const updatedTask: WorkspaceTaskRow = {
      ...movingTask,
      statusId: targetStatus.id,
      statusLabel: targetStatus.label,
      statusColor: targetStatus.color,
      systemCategory: targetStatus.systemCategory,
    };

    const nextColumns = { ...board.columns };
    const srcCol = nextColumns[sourceStatusId];
    const dstCol = nextColumns[targetStatusId];
    if (srcCol && dstCol) {
      nextColumns[sourceStatusId] = {
        ...srcCol,
        tasks: srcCol.tasks.filter((t) => t.id !== taskId),
        totalCount: Math.max(0, srcCol.totalCount - 1),
      };
      nextColumns[targetStatusId] = {
        ...dstCol,
        tasks: [updatedTask, ...dstCol.tasks],
        totalCount: dstCol.totalCount + 1,
      };
      setBoard({ ...board, columns: nextColumns });
      if (selectedTask?.id === taskId) {
        setSelectedTask(updatedTask);
      }
    }

    try {
      await api.moveTask(taskId, {
        statusId: targetStatusId,
        position: 0,
        expectedRowVersion: movingTask.rowVersion,
      });
      toast.success(`Moved to ${targetStatus.label}.`);
      await loadData();
    } catch (err) {
      setBoard(previousBoard);
      if (selectedTask?.id === taskId) {
        setSelectedTask(movingTask);
      }
      toast.error(taskMoveErrorMessage(err));
      if (err instanceof ApiClientError && err.code === "STALE_RESOURCE") {
        await loadData();
      }
    }
  };

  const handleUpdateTask = async (
    taskId: string,
    patch: {
      title?: string;
      description?: string | null;
      statusId?: string;
      assigneeId?: string | null;
      priority?: TaskPriority;
      dueAt?: string | null;
    },
  ) => {
    try {
      // A status change is versioned (§6.6); other edits are not.
      const expectedRowVersion = patch.statusId ? findBoardTask(taskId)?.rowVersion : undefined;
      await api.updateTask(
        taskId,
        expectedRowVersion === undefined ? patch : { ...patch, expectedRowVersion },
      );
      toast.success("Task updated.");
      await loadData();
      setSelectedTask((prev) =>
        prev && prev.id === taskId ? { ...prev, ...patch } : prev,
      );
    } catch (err) {
      toast.error(
        err instanceof ApiClientError &&
          (err.code === "SYSTEM_TRANSITION" || err.code === "STALE_RESOURCE")
          ? taskMoveErrorMessage(err)
          : errorCopy(err, "Could not update task."),
      );
    }
  };

  const handleDeleteTask = async (taskId: string) => {
    try {
      await api.deleteTask(taskId);
      toast.success("Task deleted.");
      if (selectedTask?.id === taskId) {
        setSelectedTask(null);
      }
      await loadData();
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not delete task."),
      );
    }
  };

  const internalMembers = React.useMemo(
    () => members.filter((m) => m.role !== "client_reviewer"),
    [members],
  );

  if (noAccess) {
    return (
      <AppStudioFrame mode="tenant" workspaceName="Codec Studio" breadcrumbs={[]} pageTitle="Project">
        <RequestAccessState projectId={projectId} fallback="This project is not available to you." />
      </AppStudioFrame>
    );
  }

  return (
    <AppStudioFrame
      mode="tenant"
      workspaceName={workspace?.workspace.name ?? "Codec Studio"}
      workspaceStatus={workspace?.workspace.status}
      breadcrumbs={[]}
      pageTitle={project?.name ?? "Project"}
      user={
        workspace?.actor
          ? {
              name: workspace.actor.name,
              email: workspace.actor.email,
              role: workspace.actor.role ?? undefined,
            }
          : undefined
      }
      headerActions={
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setMembersOpen(true)}
          >
            <UsersIcon className="size-3.5" />
            Members
          </Button>
          {canCreateTask ? (
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <PlusIcon className="size-3.5" />
              New task
            </Button>
          ) : null}
        </div>
      }
      inspector={
        selectedTask ? (
          <TaskInspectorPanel
            key={selectedTask.id}
            task={selectedTask}
            statuses={statuses}
            members={members}
            onClose={() => setSelectedTask(null)}
            onUpdate={handleUpdateTask}
            onDelete={handleDeleteTask}
          />
        ) : undefined
      }
    >
      <div className="space-y-3">
        {membersCut ? <p className="text-xs text-muted-foreground">{MEMBERS_CUT}</p> : null}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <Link
              href="/projects"
              className="inline-flex min-h-9 items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
            >
              <ArrowLeftIcon className="size-3.5" />
              All projects
            </Link>
            <h1 className="mt-1 text-display tracking-heading text-foreground">
              {project?.name ?? "Project"}
            </h1>
            {project?.description ? (
              <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
                {project.description}
              </p>
            ) : null}
          </div>

          <div className="flex items-center gap-5 text-xs text-muted-foreground">
            {project?.clientName ? (
              <span>{project.clientCompany ?? project.clientName}</span>
            ) : null}
            {project?.dueAt ? (
              <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
                <CalendarIcon className="size-3.5" />
                {formatTaskDate(project.dueAt)}
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <Tabs
            value={viewMode}
            onValueChange={(v) =>
              setViewMode(v as "kanban" | "list" | "videos" | "shares")
            }
            className="min-w-0 flex-1"
          >
            <TabsList variant="playhead">
              <TabsTrigger variant="playhead" value="kanban">
                Kanban
              </TabsTrigger>
              <TabsTrigger variant="playhead" value="list">
                List
              </TabsTrigger>
              <TabsTrigger variant="playhead" value="videos">
                Files &amp; Videos
              </TabsTrigger>
              <TabsTrigger variant="playhead" value="shares">
                Shares
              </TabsTrigger>
            </TabsList>
          </Tabs>

          <div className="flex shrink-0 flex-wrap items-center gap-2.5">
            <div className="relative w-full sm:w-52">
              <SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search tasks"
                className="min-h-11 pl-9"
              />
            </div>

            <Select
              value={priorityFilter}
              onValueChange={(v) => setPriorityFilter(v as "all" | TaskPriority)}
            >
              <SelectTrigger className="min-h-11 w-36">
                <SelectValue placeholder="Priority" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All priorities</SelectItem>
                <SelectItem value="urgent">Urgent</SelectItem>
                <SelectItem value="high">High</SelectItem>
                <SelectItem value="medium">Medium</SelectItem>
                <SelectItem value="low">Low</SelectItem>
              </SelectContent>
            </Select>

            {internalMembers.length > 0 ? (
              <Select value={assigneeFilter} onValueChange={setAssigneeFilter}>
                <SelectTrigger className="min-h-11 w-40">
                  <SelectValue placeholder="Assignee" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All assignees</SelectItem>
                  {internalMembers.map((m) => (
                    <SelectItem key={m.userId} value={m.userId}>
                      {m.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}

            <Button variant="outline" size="sm" className="min-h-11" asChild>
              <a href={api.getTasksCsvUrl(projectId)}>
                <DownloadIcon className="size-3.5" />
                Export CSV
              </a>
            </Button>
          </div>
        </div>

        {loading ? (
          <div className="py-10">
            <RenderBar label="Loading workflow" />
          </div>
        ) : error ? (
          <div className="rounded-md border border-border bg-card p-6 text-sm text-muted-foreground">
            {error}
          </div>
        ) : viewMode === "videos" ? (
          <ProjectVideosPanel projectId={projectId} />
        ) : viewMode === "shares" ? (
          <ProjectSharesPanel projectId={projectId} />
        ) : viewMode === "kanban" && board ? (
          <TaskKanbanBoard
            board={board}
            selectedTaskId={selectedTask?.id}
            canCreate={canCreateTask}
            onSelectTask={setSelectedTask}
            onMoveTask={handleMoveTask}
            onAddInColumn={(statusId) => {
              setNewStatusId(statusId);
              setCreateOpen(true);
            }}
          />
        ) : (
          <TaskListView
            tasks={listTasks}
            hasMore={listHasMore}
            canCreate={canCreateTask}
            onSelectTask={setSelectedTask}
            onLoadMore={handleLoadMoreList}
            onCreateClick={() => setCreateOpen(true)}
          />
        )}
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New task</DialogTitle>
            <DialogDescription>
              Assign one primary owner and an optional delivery deadline.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateTask} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="task-title">Title</Label>
              <Input
                id="task-title"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="Cut 60s launch reel v1"
                required
                className="min-h-11"
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="task-status">Status</Label>
                <Select value={newStatusId} onValueChange={setNewStatusId}>
                  <SelectTrigger id="task-status" className="min-h-11">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {statuses.map((st) => (
                      <SelectItem key={st.id} value={st.id}>
                        {st.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label htmlFor="task-priority">Priority</Label>
                <Select
                  value={newPriority}
                  onValueChange={(v) => setNewPriority(v as TaskPriority)}
                >
                  <SelectTrigger id="task-priority" className="min-h-11">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="low">Low</SelectItem>
                    <SelectItem value="medium">Medium</SelectItem>
                    <SelectItem value="high">High</SelectItem>
                    <SelectItem value="urgent">Urgent</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              {canAssign && canSeeTeam ? (
                <div className="space-y-2">
                  <Label htmlFor="task-assignee">Assignee</Label>
                  <Select value={newAssigneeId} onValueChange={setNewAssigneeId}>
                    <SelectTrigger id="task-assignee" className="min-h-11">
                      <SelectValue placeholder="Unassigned" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="unassigned">Unassigned</SelectItem>
                      {internalMembers.map((m) => (
                        <SelectItem key={m.userId} value={m.userId}>
                          {m.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}

              <div className="space-y-2">
                <Label htmlFor="task-due">Deadline</Label>
                <Input
                  id="task-due"
                  type="date"
                  value={newDueDate}
                  onChange={(e) => setNewDueDate(e.target.value)}
                  className="min-h-11 font-mono"
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="task-desc">Brief / notes</Label>
              <textarea
                id="task-desc"
                value={newDescription}
                onChange={(e) => setNewDescription(e.target.value)}
                rows={3}
                placeholder="Aspect ratio, music cue, or deliverable notes"
                className="w-full rounded-md border border-border bg-input px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              />
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() => setCreateOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" className="min-h-11" disabled={creating}>
                {creating ? "Creating..." : "Create task"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={membersOpen} onOpenChange={setMembersOpen}>
        <DialogContent>
          <DialogTitle>Members</DialogTitle>
          <ProjectMembersPanel projectId={projectId} perm={project?._perm} />
        </DialogContent>
      </Dialog>
    </AppStudioFrame>
  );
}
