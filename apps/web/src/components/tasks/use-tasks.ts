"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MAX_PAGE_SIZE, type TaskPriority } from "@repo/shared";
import { useToast } from "@/components/ui";
import { taskMoveErrorMessage } from "@/components/projects/task-move-errors";
import { api, ApiClientError, type KanbanBoardResponse, type WorkspaceTaskRow } from "@/lib/api-client";
import { HIERARCHY_KEY } from "@/lib/hierarchy";
import { errorCopy } from "@/lib/reason-copy";
import { PICKER_CAP, useCursorList } from "@/lib/use-cursor-list";

export interface TaskFilter {
  projectId?: string;
  priority?: TaskPriority;
  assigneeId?: string;
  search?: string;
}
export type TaskPatch = Parameters<typeof api.updateTask>[1];

const tasksOf = (page: { tasks: WorkspaceTaskRow[] }) => page.tasks;
const onBoard = (board: KanbanBoardResponse | undefined, id: string) =>
  Object.values(board?.columns ?? {})
    .flatMap((column) => column.tasks)
    .find((task) => task.id === id);

/** The board as it will be once the server agrees: the task first in its new column. */
export function movedOnBoard(board: KanbanBoardResponse, task: WorkspaceTaskRow, statusId: string): KanbanBoardResponse {
  const status = board.statuses.find(({ id }) => id === statusId);
  const from = board.columns[task.statusId];
  const to = board.columns[statusId];
  if (!status || !from || !to || from === to) return board;
  const moved = {
    ...task,
    statusId,
    statusLabel: status.label,
    statusColor: status.color,
    systemCategory: status.systemCategory,
  };
  return {
    ...board,
    columns: {
      ...board.columns,
      [task.statusId]: { ...from, tasks: from.tasks.filter(({ id }) => id !== task.id), totalCount: Math.max(0, from.totalCount - 1) },
      [statusId]: { ...to, tasks: [moved, ...to.tasks], totalCount: to.totalCount + 1 },
    },
  };
}

/** A task that no filter or page in view holds: read from the list, as there is no address for one. */
async function findTask(id: string, projectId?: string): Promise<WorkspaceTaskRow | null> {
  let cursor: string | undefined;
  for (let read = 0; read < PICKER_CAP; read += MAX_PAGE_SIZE) {
    const page = await api.listTasks({ projectId, cursor, limit: MAX_PAGE_SIZE });
    const found = page.tasks.find((task) => task.id === id);
    if (found) return found;
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return null;
}

/** The board or the list of the tasks in `filter`, the one that is open, and what may be done to them. */
export function useTasks(view: "board" | "list", filter: TaskFilter, openId: string | null) {
  const client = useQueryClient();
  const { push } = useToast();
  const boardKey = ["tasks", "board", filter];
  const board = useQuery({
    queryKey: boardKey,
    queryFn: () => api.getKanbanBoard(filter),
    enabled: view === "board",
    placeholderData: (previous) => previous,
  });
  const list = useCursorList({
    queryKey: ["tasks", "list", filter],
    fetchPage: (cursor: string | undefined) => api.listTasks({ ...filter, cursor, limit: MAX_PAGE_SIZE / 2 }),
    itemsOf: tasksOf,
    enabled: view === "list",
  });
  const statuses = useQuery({
    queryKey: ["tasks", "statuses"],
    queryFn: () => api.listWorkflowStatuses(),
    enabled: view === "list",
  });

  const inView = openId ? (view === "board" ? onBoard(board.data, openId) : list.items.find(({ id }) => id === openId)) : undefined;
  const isReady = view === "board" ? board.data !== undefined : list.first !== undefined;
  const elsewhere = useQuery({
    queryKey: ["tasks", "one", openId, filter.projectId],
    queryFn: () => findTask(openId!, filter.projectId),
    enabled: openId !== null && isReady && !inView,
  });

  const refresh = async () => {
    void client.invalidateQueries({ queryKey: ["edited"] });
    void client.invalidateQueries({ queryKey: ["projects"] });
    void client.invalidateQueries({ queryKey: HIERARCHY_KEY });
    await client.invalidateQueries({ queryKey: ["tasks"] });
  };

  return {
    board,
    list,
    statuses: board.data?.statuses ?? statuses.data?.statuses ?? [],
    open: inView ?? elsewhere.data ?? null,
    /** True once it is certain that the open task is not among what this person is shown. */
    isOpenMissing: openId !== null && !inView && elsewhere.data === null,
    refresh,

    /** Shown at once, and put back if the server refuses. */
    async move(taskId: string, statusId: string) {
      const before = client.getQueryData<KanbanBoardResponse>(boardKey);
      const task = onBoard(before, taskId);
      const target = before?.statuses.find(({ id }) => id === statusId);
      if (!before || !task || !target || task.statusId === statusId || !task._perm?.actions.includes("update")) return;
      // An answer that is on its way would bring the old column back.
      await client.cancelQueries({ queryKey: boardKey });
      client.setQueryData(boardKey, movedOnBoard(before, task, statusId));
      try {
        await api.moveTask(taskId, { statusId, position: 0, expectedRowVersion: task.rowVersion });
        push({ message: `Moved to ${target.label}.`, tone: "success" });
        await refresh();
      } catch (error) {
        client.setQueryData(boardKey, before);
        push({ message: taskMoveErrorMessage(error), tone: "urgent" });
        if (error instanceof ApiClientError && error.code === "STALE_RESOURCE") await refresh();
      }
    },

    async update(task: WorkspaceTaskRow, patch: TaskPatch) {
      try {
        // A status change is versioned (§6.6); other edits are not.
        await api.updateTask(task.id, patch.statusId ? { ...patch, expectedRowVersion: task.rowVersion } : patch);
        push({ message: "Task updated.", tone: "success" });
      } catch (error) {
        const isMove = error instanceof ApiClientError && (error.code === "SYSTEM_TRANSITION" || error.code === "STALE_RESOURCE");
        push({ message: isMove ? taskMoveErrorMessage(error) : errorCopy(error, "Could not update task."), tone: "urgent" });
      }
      await refresh();
    },

    async remove(taskId: string) {
      try {
        await api.deleteTask(taskId);
        push({ message: "Task deleted.", tone: "success" });
      } catch (error) {
        push({ message: errorCopy(error, "Could not delete task."), tone: "urgent" });
        return false;
      }
      await refresh();
      return true;
    },
  };
}
