"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { CalendarIcon, FolderKanbanIcon, PlusIcon, SearchIcon } from "lucide-react";
import type { ProjectStatus, TaskPriority } from "@repo/shared";
import {
  Button,
  CountNumeral,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  FilmLeader,
  getClipColor,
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
import { AccessRequestsPanel } from "@/components/projects/access-requests-panel";
import { TaskInspectorPanel } from "@/components/projects/task-inspector-panel";
import { taskMoveErrorMessage } from "@/components/projects/task-move-errors";
import {
  TaskKanbanBoard,
  TaskListView,
} from "@/components/projects/task-views";
import {
  api,
  ApiClientError,
  type KanbanBoardResponse,
  type WorkflowStatusRow,
  type WorkspaceClientRow,
  type WorkspaceCurrentResponse,
  type WorkspaceMemberRow,
  type WorkspaceProjectRow,
  type WorkspaceTaskRow,
} from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";
import { CLIENTS_CUT, fetchAllClients, fetchAllMembers, MEMBERS_CUT, useCursorList } from "@/lib/use-cursor-list";
import { LoadMore } from "@/components/ui/data-table";

const PROJECT_STATUS_LABELS: Record<ProjectStatus, string> = {
  active: "Active",
  on_hold: "On hold",
  completed: "Completed",
  archived: "Archived",
};

function formatDateShort(iso: string | null): string {
  if (!iso) return "No deadline";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "No deadline";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

const projectsOf = (page: { projects: WorkspaceProjectRow[] }) => page.projects;

export function ProjectsDirectoryClient() {
  const [workspace, setWorkspace] = React.useState<WorkspaceCurrentResponse | null>(
    null,
  );
  const projectList = useCursorList({
    queryKey: ["projects"],
    fetchPage: (cursor: string | undefined, signal: AbortSignal) => api.listProjects(undefined, { cursor }, signal),
    itemsOf: projectsOf,
  });
  const { items: projects, reload: reloadProjects } = projectList;
  /** What the server says may be done in this workspace (Invariant 11). */
  const workspaceActions = React.useMemo(() => projectList.first?._perm?.actions ?? [], [projectList.first]);
  const canViewTeam = workspaceActions.includes("view_team");
  /** Counts cover what is loaded; the plus says there is more. */
  const more = projectList.hasMore ? "+" : "";
  const [clients, setClients] = React.useState<WorkspaceClientRow[]>([]);
  const [members, setMembers] = React.useState<WorkspaceMemberRow[]>([]);
  const [cutPickers, setCutPickers] = React.useState<string[]>([]);
  const [statuses, setStatuses] = React.useState<WorkflowStatusRow[]>([]);
  const [board, setBoard] = React.useState<KanbanBoardResponse | null>(null);
  const [listTasks, setListTasks] = React.useState<WorkspaceTaskRow[]>([]);
  const [listCursor, setListCursor] = React.useState<string | null>(null);
  const [listHasMore, setListHasMore] = React.useState(false);

  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const [activeTab, setActiveTab] = React.useState<"projects" | "kanban" | "list">(
    "projects",
  );
  const [statusFilter, setStatusFilter] = React.useState<"all" | ProjectStatus>(
    "all",
  );
  const [assignedOnly, setAssignedOnly] = React.useState(false);
  const [searchQuery, setSearchQuery] = React.useState("");
  const [selectedTask, setSelectedTask] = React.useState<WorkspaceTaskRow | null>(
    null,
  );

  // `/projects?new=1` (the rail's "+ New") opens the dialog once the server allows it.
  const router = useRouter();
  const wantsNew = useSearchParams().get("new") === "1";
  const [createChoice, setCreateOpen] = React.useState<boolean | null>(null);
  // Every arrival at ?new=1 (a second "+ New" click included) starts from the URL again.
  const [seenNew, setSeenNew] = React.useState(wantsNew);
  if (seenNew !== wantsNew) {
    setSeenNew(wantsNew);
    if (wantsNew) setCreateOpen(null);
  }
  /** Closing clears ?new=1, so the next "+ New" is a real navigation that reopens the dialog. */
  const setCreate = (open: boolean) => {
    setCreateOpen(open);
    if (!open && wantsNew) router.replace("/projects");
  };
  const [newName, setNewName] = React.useState("");
  const [newDescription, setNewDescription] = React.useState("");
  const [newClientId, setNewClientId] = React.useState<string>("none");
  const [newDueDate, setNewDueDate] = React.useState("");
  const [grantContacts, setGrantContacts] = React.useState(false);
  const contactCount = clients.find((client) => client.id === newClientId)?.contactCount ?? 0;
  const [creating, setCreating] = React.useState(false);

  const loadDirectory = React.useCallback(async () => {
    setError(null);
    try {
      const [ws, kanbanRes, listRes] = await Promise.all([
        api.getCurrentWorkspace(),
        api.getKanbanBoard({}),
        api.listTasks({ limit: 50 }),
        reloadProjects(),
      ]);
      setWorkspace(ws);
      setBoard(kanbanRes);
      setStatuses(kanbanRes.statuses);
      setListTasks(listRes.tasks);
      setListCursor(listRes.nextCursor);
      setListHasMore(listRes.hasMore);
    } catch (err) {
      const message =
        errorCopy(err, "Could not load studio projects.");
      setError(message);
    } finally {
      setLoading(false);
    }
  }, [reloadProjects]);

  React.useEffect(() => {
    let active = true;
    Promise.all([
      api.getCurrentWorkspace(),
      api.getKanbanBoard({}),
      api.listTasks({ limit: 50 }),
    ])
      .then(([ws, kanbanRes, listRes]) => {
        if (!active) return;
        setWorkspace(ws);
        setBoard(kanbanRes);
        setStatuses(kanbanRes.statuses);
        setListTasks(listRes.tasks);
        setListCursor(listRes.nextCursor);
        setListHasMore(listRes.hasMore);
      })
      .catch((err) => {
        if (!active) return;
        setError(
          errorCopy(err, "Could not load studio projects."),
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  React.useEffect(() => {
    if (!canViewTeam) return;
    let active = true;
    Promise.all([fetchAllClients(), fetchAllMembers()])
      .then(([clientRes, membersRes]) => {
        if (!active) return;
        setClients(clientRes.items);
        setMembers(membersRes.items);
        setCutPickers([
          ...(clientRes.truncated ? [CLIENTS_CUT] : []),
          ...(membersRes.truncated ? [MEMBERS_CUT] : []),
        ]);
      })
      .catch((err) => active && setError(errorCopy(err, "Could not load studio projects.")));
    return () => {
      active = false;
    };
  }, [canViewTeam]);

  const listError =
    error ?? (projectList.error ? errorCopy(projectList.error, "Could not load studio projects.") : null);

  const canCreateProject = workspaceActions.includes("manage_projects");
  const createOpen = createChoice ?? (wantsNew && canCreateProject);
  const canClaim = workspaceActions.includes("claim_project");

  const filteredProjects = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return projects.filter((project) => {
      if (statusFilter !== "all" && project.status !== statusFilter) {
        return false;
      }
      if (assignedOnly && !project.isAssignedToMe) {
        return false;
      }
      if (!q) return true;
      return (
        project.name.toLowerCase().includes(q) ||
        (project.clientName?.toLowerCase().includes(q) ?? false) ||
        (project.clientCompany?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [assignedOnly, projects, searchQuery, statusFilter]);

  const filteredListTasks = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return listTasks;
    return listTasks.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.projectName.toLowerCase().includes(q),
    );
  }, [listTasks, searchQuery]);

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || creating) return;

    setCreating(true);
    try {
      const dueAt = newDueDate
        ? new Date(`${newDueDate}T23:59:59Z`).toISOString()
        : null;
      await api.createProject({
        name: newName.trim(),
        description: newDescription.trim() || null,
        clientId: newClientId === "none" ? null : newClientId,
        status: "active",
        dueAt,
        ...(grantContacts && contactCount > 0 ? { grantClientContacts: true } : {}),
      });
      toast.success("Project created.");
      setNewName("");
      setNewDescription("");
      setNewClientId("none");
      setGrantContacts(false);
      setNewDueDate("");
      setCreate(false);
      await loadDirectory();
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not create project."),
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
      await loadDirectory();
    } catch (err) {
      setBoard(previousBoard);
      if (selectedTask?.id === taskId) {
        setSelectedTask(movingTask);
      }
      toast.error(taskMoveErrorMessage(err));
      if (err instanceof ApiClientError && err.code === "STALE_RESOURCE") {
        await loadDirectory();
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
      await loadDirectory();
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
      await loadDirectory();
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not delete task."),
      );
    }
  };

  const handleLoadMoreList = async () => {
    if (!listCursor || !listHasMore) return;
    try {
      const res = await api.listTasks({ cursor: listCursor, limit: 50 });
      setListTasks((prev) => [...prev, ...res.tasks]);
      setListCursor(res.nextCursor);
      setListHasMore(res.hasMore);
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not load more tasks."),
      );
    }
  };

  return (
    <AppStudioFrame
      mode="tenant"
      workspaceName={workspace?.workspace.name ?? "Codec Studio"}
      workspaceStatus={workspace?.workspace.status}
      breadcrumbs={[]}
      pageTitle="Projects"
      isPlatformAdmin={workspace?.actor.isPlatformAdmin}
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
        canCreateProject ? (
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            <PlusIcon className="size-3.5" />
            New project
          </Button>
        ) : null
      }
      inspector={
        selectedTask && activeTab !== "projects" ? (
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
      <div className="space-y-4">
        {cutPickers.map((note) => (
          <p key={note} className="text-xs text-muted-foreground">
            {note}
          </p>
        ))}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-display tracking-heading text-foreground">
              Projects
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Active productions, Kanban workflow, and deliverable deadlines.
            </p>
          </div>
          <div className="flex items-center gap-6">
            <div>
              <span className="block text-xs text-muted-foreground">Projects</span>
              <CountNumeral value={projects.length} className="text-2xl" />
              {more}
            </div>
            <div>
              <span className="block text-xs text-muted-foreground">Active</span>
              <CountNumeral
                value={projects.filter((p) => p.status === "active").length}
                className="text-2xl"
              />
              {more}
            </div>
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <Tabs
            value={activeTab}
            onValueChange={(v) => {
              const next = v as "projects" | "kanban" | "list";
              setActiveTab(next);
              if (next === "projects") setSelectedTask(null);
            }}
            className="min-w-0 flex-1"
          >
            <TabsList variant="playhead">
              <TabsTrigger variant="playhead" value="projects">
                Projects
              </TabsTrigger>
              <TabsTrigger variant="playhead" value="kanban">
                Kanban
              </TabsTrigger>
              <TabsTrigger variant="playhead" value="list">
                List
              </TabsTrigger>
            </TabsList>
          </Tabs>

          <div className="flex shrink-0 flex-wrap items-center gap-2.5">
            {activeTab === "projects" ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant={assignedOnly ? "secondary" : "outline"}
                  className="min-h-11"
                  onClick={() => setAssignedOnly((prev) => !prev)}
                >
                  {assignedOnly ? "Assigned to me: On" : "Assigned to me"}
                </Button>
                <Select
                  value={statusFilter}
                  onValueChange={(v) => setStatusFilter(v as "all" | ProjectStatus)}
                >
                  <SelectTrigger className="min-h-11 w-36">
                    <SelectValue placeholder="Status" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All statuses</SelectItem>
                    <SelectItem value="active">Active</SelectItem>
                    <SelectItem value="on_hold">On hold</SelectItem>
                    <SelectItem value="completed">Completed</SelectItem>
                    <SelectItem value="archived">Archived</SelectItem>
                  </SelectContent>
                </Select>
              </>
            ) : null}

            <div className="relative w-full sm:w-64">
              <SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  activeTab === "projects"
                    ? "Filter projects or clients"
                    : "Filter tasks or projects"
                }
                className="min-h-11 pl-9"
              />
            </div>
          </div>
        </div>

        {canCreateProject ? <AccessRequestsPanel onApproved={() => void loadDirectory()} /> : null}

        {loading || (activeTab === "projects" && projectList.loading) ? (
          <div className="py-10">
            <RenderBar label="Loading studio workspace" />
          </div>
        ) : listError ? (
          <div className="rounded-md border border-border bg-card p-6 text-sm text-muted-foreground">
            {listError}
          </div>
        ) : activeTab === "kanban" && board ? (
          <TaskKanbanBoard
            board={board}
            selectedTaskId={selectedTask?.id}
            showProjectName
            onSelectTask={setSelectedTask}
            onMoveTask={handleMoveTask}
          />
        ) : activeTab === "list" ? (
          <TaskListView
            tasks={filteredListTasks}
            hasMore={listHasMore}
            showProjectName
            onSelectTask={setSelectedTask}
            onLoadMore={handleLoadMoreList}
          />
        ) : filteredProjects.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia>
                <FilmLeader />
              </EmptyMedia>
              <EmptyTitle>No projects yet</EmptyTitle>
              <EmptyDescription>
                {canCreateProject
                  ? "Create your first project to organize deliverables and workflow columns."
                  : "No projects match the current filter."}
              </EmptyDescription>
            </EmptyHeader>
            {canCreateProject ? (
              <Button className="min-h-11" onClick={() => setCreateOpen(true)}>
                New project
              </Button>
            ) : null}
          </Empty>
        ) : (
          <div className="space-y-4">
            {canClaim &&
            !assignedOnly &&
            projects.some((p) => p.status === "active" && !p.isAssignedToMe) ? (
              <div className="space-y-3 rounded-2xl border border-border bg-surface p-card">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-medium text-foreground">
                    Available to claim
                  </h2>
                  <span className="font-mono text-xs text-muted-foreground">
                    {
                      projects.filter(
                        (p) => p.status === "active" && !p.isAssignedToMe,
                      ).length
                    }
                    {more}{" "}
                    open
                  </span>
                </div>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {projects
                    .filter((p) => p.status === "active" && !p.isAssignedToMe)
                    .slice(0, 6)
                    .map((p) => (
                      <div
                        key={`claim-${p.id}`}
                        className="flex items-center justify-between gap-3 rounded-xl border border-border bg-background/50 p-3.5"
                      >
                        <div className="min-w-0">
                          <Link
                            href={`/projects/${encodeURIComponent(p.id)}`}
                            className="block truncate text-sm font-medium text-foreground hover:underline"
                          >
                            {p.name}
                          </Link>
                          <p className="text-xs text-muted-foreground">
                            {p.openTasks} open task{p.openTasks === 1 ? "" : "s"}
                          </p>
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={async () => {
                            try {
                              await api.claimProject(p.id);
                              toast.success(`Claimed "${p.name}".`);
                              await loadDirectory();
                            } catch (err) {
                              toast.error(
                                errorCopy(err, "Could not claim project."),
                              );
                            }
                          }}
                        >
                          Claim
                        </Button>
                      </div>
                    ))}
                </div>
              </div>
            ) : null}

            <div className="divide-y divide-border rounded-2xl border border-border bg-surface">
            {filteredProjects.map((project) => {
              const clip = getClipColor(project.id);
              return (
                <Link
                  key={project.id}
                  href={`/projects/${encodeURIComponent(project.id)}`}
                  className="group flex min-h-14 flex-col gap-3 px-4 py-3.5 transition-colors hover:bg-accent/50 sm:flex-row sm:items-center sm:justify-between"
                  style={{ borderLeft: `4px solid ${clip.hex}` }}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2.5">
                      <FolderKanbanIcon className="size-4 shrink-0 text-muted-foreground" />
                      <span className="truncate text-sm font-medium text-foreground group-hover:text-white">
                        {project.name}
                      </span>
                      {project.isAssignedToMe ? (
                        <span className="rounded bg-secondary px-1.5 py-0.5 text-xs font-medium text-foreground">
                          Assigned
                        </span>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      <span>
                        {project.clientCompany ??
                          project.clientName ??
                          "Internal studio"}
                      </span>
                      <span>{PROJECT_STATUS_LABELS[project.status]}</span>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-6 text-xs text-muted-foreground">
                    <div className="flex items-center gap-1.5 font-mono tabular-nums">
                      <CalendarIcon className="size-3.5" />
                      <span>{formatDateShort(project.dueAt)}</span>
                    </div>
                    <div className="text-right font-mono tabular-nums">
                      <span className="text-foreground">
                        {String(project.openTasks).padStart(2, "0")}
                      </span>
                      <span> / {String(project.totalTasks).padStart(2, "0")} open</span>
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>
          </div>
        )}

        {activeTab === "projects" && projectList.hasMore ? (
          <div className="space-y-2">
            <p className="text-center text-xs text-muted-foreground">
              Search and filters cover the projects loaded so far.
            </p>
            <LoadMore loading={projectList.loadingMore} onClick={projectList.loadMore} />
          </div>
        ) : null}
      </div>

      <Dialog open={createOpen} onOpenChange={setCreate}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New project</DialogTitle>
            <DialogDescription>
              Set up a production container for deliverables and deadlines.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateProject} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="proj-name">Project name</Label>
              <Input
                id="proj-name"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Q4 launch film"
                required
                className="min-h-11"
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="proj-client">Client</Label>
                <Select
                  value={newClientId}
                  onValueChange={(value) => {
                    setNewClientId(value);
                    setGrantContacts(false);
                  }}
                >
                  <SelectTrigger id="proj-client" className="min-h-11">
                    <SelectValue placeholder="Internal studio" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Internal studio</SelectItem>
                    {clients.map((client) => (
                      <SelectItem key={client.id} value={client.id}>
                        {client.company
                          ? `${client.name} (${client.company})`
                          : client.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label htmlFor="proj-due">Deadline</Label>
                <Input
                  id="proj-due"
                  type="date"
                  value={newDueDate}
                  onChange={(e) => setNewDueDate(e.target.value)}
                  className="min-h-11 font-mono"
                />
              </div>
            </div>

            {contactCount > 0 ? (
              <label className="flex min-h-11 items-center gap-2 text-sm text-foreground">
                <input
                  type="checkbox"
                  checked={grantContacts}
                  onChange={(e) => setGrantContacts(e.target.checked)}
                  className="size-4 accent-accent-bg"
                />
                <span>{`Give this client's contacts access (${contactCount} ${contactCount === 1 ? "person" : "people"})`}</span>
              </label>
            ) : null}

            <div className="space-y-2">
              <Label htmlFor="proj-desc">Brief notes</Label>
              <textarea
                id="proj-desc"
                value={newDescription}
                onChange={(e) => setNewDescription(e.target.value)}
                rows={3}
                placeholder="Deliverable specs, aspect ratios, or cut notes"
                className="w-full rounded-md border border-border bg-input px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              />
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() => setCreate(false)}
              >
                Cancel
              </Button>
              <Button type="submit" className="min-h-11" disabled={creating}>
                {creating ? "Creating..." : "Create project"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </AppStudioFrame>
  );
}
