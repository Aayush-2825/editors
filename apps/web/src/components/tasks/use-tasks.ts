"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MAX_PAGE_SIZE } from "@repo/shared";
import { useToast, type ToastInput } from "@/components/ui";
import { BOARD_UNREAD, taskMoveErrorMessage } from "@/components/projects/task-move-errors";
import { api, ApiClientError, type WorkspaceTaskRow } from "@/lib/api-client";
import { HIERARCHY_KEY } from "@/lib/hierarchy";
import { errorCopy } from "@/lib/reason-copy";
import { onReturn } from "@/lib/refetch-on-return";
import { PICKER_CAP, useCursorList } from "@/lib/use-cursor-list";
import { longer, readBoard, readLane, reorderTask, transitionTask, type Board, type Lane, type TaskFilter } from "./board-api";
import { findCard, neighboursAt, placeNow, type Place } from "./board-places";
import { isReopening, refusalOf } from "./board-rules";

export type TaskPatch = Parameters<typeof api.updateTask>[1];

const tasksOf = (page: { tasks: WorkspaceTaskRow[] }) => page.tasks;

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

/** The board or the list of the tasks in `filter` (neither is read until it is known which), the one that is open, and what may be done to them. */
export function useTasks(view: "board" | "list" | null, filter: TaskFilter, openId: string | null) {
  const client = useQueryClient();
  const { push } = useToast();
  const [movingId, setMovingId] = React.useState<string | null>(null);
  /** The lane whose next page is on its way. */
  const [readingId, setReadingId] = React.useState<string | null>(null);
  const boardKey = ["tasks", "board", filter];
  const board = useQuery({
    queryKey: boardKey,
    queryFn: () => readBoard(filter, () => client.getQueryData<Board>(boardKey)),
    enabled: view === "board",
    placeholderData: (previous) => previous,
    ...onReturn,
  });
  const list = useCursorList({
    queryKey: ["tasks", "list", filter],
    fetchPage: (cursor: string | undefined) => api.listTasks({ ...filter, cursor, limit: MAX_PAGE_SIZE / 2 }),
    itemsOf: tasksOf,
    enabled: view === "list",
    isReadOnReturn: true,
  });
  const statuses = useQuery({
    queryKey: ["tasks", "statuses"],
    queryFn: () => api.listWorkflowStatuses(),
    enabled: view === "list",
  });

  const inView = openId ? (view === "board" ? findCard(board.data, openId) : list.items.find(({ id }) => id === openId)) : undefined;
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

  /** Changes a lane that still ends at `cursor`; false when it was read again since. */
  const changeLane = (statusId: string, cursor: string, change: (lane: Lane) => Lane) => {
    const now = client.getQueryData<Board>(boardKey);
    const lane = now?.columns[statusId];
    if (!now || lane?.nextCursor !== cursor) return false;
    client.setQueryData<Board>(boardKey, { ...now, columns: { ...now.columns, [statusId]: change(lane) } });
    return true;
  };

  /** Known from then on, so that the board brings that page too whenever it is read again. */
  const wantMore = (statusId: string, cursor: string) =>
    changeLane(statusId, cursor, (lane) => ({ ...lane, pages: (lane.pages ?? 1) + 1 }));

  /** Nothing is shown before the server has agreed: a move is read back, and so is a refusal. */
  const send = async (task: WorkspaceTaskRow, place: Place, reason?: string): Promise<{ isMoved: boolean; toast: ToastInput }> => {
    const { status, others } = place;
    setMovingId(task.id);
    const isReorder = status.id === task.statusId;
    let isMoved = false;
    let toast: ToastInput;
    try {
      if (isReorder) await reorderTask(task.id, neighboursAt(place));
      else {
        await transitionTask(task.id, {
          toStatusId: status.id,
          expectedRowVersion: task.rowVersion,
          ...(reason ? { reason } : {}),
          // None to name: a filter may hide the cards that are there, and the end is the only place known.
          ...(others.length > 0 ? neighboursAt(place) : {}),
        });
        // Under the last card that is shown is where the next page begins, and that is where it went.
        const cursor = client.getQueryData<Board>(boardKey)?.columns[status.id]?.nextCursor;
        if (cursor && place.index === others.length) wantMore(status.id, cursor);
      }
      isMoved = true;
      toast = { message: `Moved ${isReorder ? "within" : "to"} ${status.label}.`, tone: "success" };
    } catch (error) {
      toast = { message: taskMoveErrorMessage(error, status.systemCategory), tone: "urgent" };
    }
    await refresh();
    if (client.getQueryState(boardKey)?.status === "error") toast = { message: BOARD_UNREAD, tone: "urgent" };
    setMovingId(null);
    return { isMoved, toast };
  };

  return {
    board,
    list,
    statuses: board.data?.statuses ?? statuses.data?.statuses ?? [],
    open: inView ?? elsewhere.data ?? null,
    /** True once it is certain that the open task is not among what this person is shown. */
    isOpenMissing: openId !== null && !inView && elsewhere.data === null,
    refresh,

    readingId,

    async loadMore(statusId: string) {
      const cursor = client.getQueryData<Board>(boardKey)?.columns[statusId]?.nextCursor;
      if (!cursor || readingId !== null) return;
      setReadingId(statusId);
      wantMore(statusId, cursor);
      try {
        const next = await readLane(statusId, filter, cursor);
        changeLane(statusId, cursor, (lane) => longer(lane, next));
      } catch (error) {
        const isMissing = changeLane(statusId, cursor, (lane) => ({ ...lane, pages: (lane.pages ?? 1) - 1 }));
        if (isMissing) push({ message: errorCopy(error, "The rest of this column could not be loaded. Try again."), tone: "urgent" });
      }
      setReadingId(null);
    },

    /** The card whose move the server has not answered yet. */
    movingId,

    async move(task: WorkspaceTaskRow, place: Place) {
      if (movingId !== null) return;
      const refusal = refusalOf(task, place.status);
      push(refusal ? { message: refusal.drop, tone: "urgent" } : (await send(task, place)).toast);
    },

    /** Resolves to why it was refused, for the dialog to say while it keeps the reason; null once it is moved. */
    async reopen(task: WorkspaceTaskRow, place: Place, reason: string): Promise<string | null> {
      if (!isReopening(task, place.status)) return "This task is no longer delivered.";
      const refusal = refusalOf(task, place.status);
      if (refusal) return refusal.drop;
      const { isMoved, toast } = await send(task, place, reason);
      if (!isMoved) return toast.message;
      push(toast);
      return null;
    },

    /** A card and the place it was headed for, on the board as it was last read; null when either is gone. */
    asItIs({ task: { id }, place }: { task: WorkspaceTaskRow; place: Place }) {
      const now = client.getQueryData<Board>(boardKey);
      const task = findCard(now, id);
      const there = now && task ? placeNow(now, id, place) : null;
      return task && there ? { task, place: there } : null;
    },

    async update(task: WorkspaceTaskRow, patch: TaskPatch) {
      try {
        // A status change is versioned (§6.6); other edits are not.
        await api.updateTask(task.id, patch.statusId ? { ...patch, expectedRowVersion: task.rowVersion } : patch);
        push({ message: "Task updated.", tone: "success" });
      } catch (error) {
        const isMove = error instanceof ApiClientError && (error.code === "SYSTEM_TRANSITION" || error.code === "STALE_RESOURCE");
        const to = (board.data ?? statuses.data)?.statuses.find(({ id }) => id === patch.statusId)?.systemCategory;
        push({ message: isMove ? taskMoveErrorMessage(error, to) : errorCopy(error, "Could not update task."), tone: "urgent" });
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
