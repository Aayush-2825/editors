"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import { EDITED_STATUSES, MAX_PAGE_SIZE, type EditedStatus, type WorkflowSystemCategory } from "@repo/shared";
import { useToast, type StatusName } from "@/components/ui";
import { api, ApiClientError, type EditedVideo, type WorkspaceTaskRow } from "@/lib/api-client";
import { offers } from "@/lib/perm";
import { errorCopy } from "@/lib/reason-copy";
import { onReturn } from "@/lib/refetch-on-return";
import { PICKER_CAP } from "@/lib/use-cursor-list";

/** Archived videos are not in the list of `/edited`, so there is nothing to filter for. */
export const VIDEO_STATUSES = EDITED_STATUSES.filter((status) => status !== "archived");

export const VIDEO_STATUS: Record<EditedStatus, { label: string; status: StatusName }> = {
  backlog: { label: "Backlog", status: "neutral" },
  in_progress: { label: "In progress", status: "progress" },
  in_review: { label: "In review", status: "attention" },
  changes_requested: { label: "Changes requested", status: "urgent" },
  ready_to_send: { label: "Ready to send", status: "attention" },
  approved: { label: "Approved", status: "success" },
  delivered: { label: "Delivered", status: "success" },
  archived: { label: "Archived", status: "neutral" },
};

const URL_STATE = {
  status: parseAsStringLiteral(VIDEO_STATUSES),
  group: parseAsString,
  editor: parseAsStringLiteral(["me", "none"]),
  edited: parseAsStringLiteral(["grid", "list"]),
};

/** What is chosen in the Edited section, all of it in the address. */
export const useEditedUrl = () => useQueryStates(URL_STATE);

/** The groups of a project (`folder_name` of its videos), how many are archived, and what may be downloaded. */
export function useVideoGroups(projectId: string) {
  const folders = useQuery({
    queryKey: ["edited", projectId, "groups"],
    queryFn: () => api.listProjectFolders(projectId),
  });
  const videos = useQuery({
    queryKey: ["edited", projectId, "summary"],
    queryFn: ({ signal }) => api.listProjectVideos(projectId, undefined, { archived: "false", limit: 10 }, signal),
  });
  return React.useMemo(() => {
    const rows = folders.data?.folders ?? [];
    const counted = videos.data?.folderCounts.folders.map((folder) => folder.folderName) ?? [];
    return {
      names: [...new Set([...rows.map((folder) => folder.name), ...counted])].sort((a, b) => a.localeCompare(b)),
      /** Undefined for a group that only its videos name: there is no row to delete. */
      idOf: (name: string) => rows.find((folder) => folder.name === name)?.id,
      archived: videos.data?.folderCounts.archived ?? 0,
      canDownload: videos.data?.assets.some((video) => video.versions[0]?._perm?.actions.includes("download")) ?? false,
    };
  }, [folders.data, videos.data]);
}

async function tasksOfProject(projectId: string) {
  const byId = new Map<string, WorkspaceTaskRow>();
  let cursor: string | undefined;
  do {
    const page = await api.listTasks({ projectId, cursor, limit: MAX_PAGE_SIZE });
    for (const task of page.tasks) byId.set(task.id, task);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && byId.size < PICKER_CAP);
  return byId;
}

/** Moving between two statuses of these is a manager's decision (`assertSameCategoryMove`). */
const MANAGER_ONLY: readonly WorkflowSystemCategory[] = ["in_review", "approved", "delivered", "archived"];

/** Archiving is a manager's at every status, so a task that refuses it for its state alone says so too. */
const isManagerOf = (perm: WorkspaceTaskRow["_perm"]) => offers(perm, "archive") || perm?.denied?.archive === "state";

/**
 * Why a person cannot move this task to `to` by hand, or undefined if they can (§4.3):
 * the review makes most moves, and the server refuses them to everybody.
 */
export function blockedMove({ systemCategory: from, _perm }: WorkspaceTaskRow, to: WorkflowSystemCategory) {
  const byManager = isManagerOf(_perm) ? undefined : "by a manager";
  if (from === to) return MANAGER_ONLY.includes(from) ? byManager : undefined;
  switch (to) {
    case "backlog":
      return from === "archived" ? byManager : "work has started";
    case "in_progress":
      if (from === "backlog" || from === "changes_requested") return undefined;
      return from === "delivered" || from === "archived" ? "work has ended" : "set by the review";
    case "delivered":
      if (from !== "approved") return "after approval";
      return offers(_perm, "deliver") ? undefined : "by a manager";
    default:
      return "set by the review";
  }
}

function statusRefusal(error: unknown) {
  const code = error instanceof ApiClientError ? error.code : undefined;
  if (code === "SYSTEM_TRANSITION") return "The review sets this status. Request a review on the video instead.";
  if (code === "STALE_RESOURCE") return "Someone else changed this video. It is up to date now, so try again.";
  return errorCopy(error, "Could not change the status.");
}

/**
 * The status of a video is that of its task, and a change of it needs the version of
 * that task (§6.6). `/edited` does not send it, so the tasks are read beside it.
 */
export function useVideoStatus(projectId: string, hasTasks: boolean) {
  const queryClient = useQueryClient();
  const { push } = useToast();
  const [changing, setChanging] = React.useState<{ taskId: string; statusId: string } | null>(null);
  const tasks = useQuery({
    queryKey: ["tasks", "of-project", projectId],
    queryFn: () => tasksOfProject(projectId),
    enabled: hasTasks,
    // As the videos beside them: a change needs the version of the task.
    ...onReturn,
  });
  const statuses = useQuery({
    queryKey: ["tasks", "statuses"],
    queryFn: () => api.listWorkflowStatuses(),
    enabled: hasTasks,
  });
  return {
    /** All of them, so that one sees the way of a video. Archiving is in its menu. */
    optionsFor: (task: WorkspaceTaskRow) =>
      (statuses.data?.statuses ?? [])
        .filter(({ id, systemCategory }) => systemCategory !== "archived" || id === task.statusId)
        .map(({ id, label, systemCategory }) => ({
          value: id,
          label,
          status: VIDEO_STATUS[systemCategory].status,
          blocked: id === task.statusId ? undefined : blockedMove(task, systemCategory),
        })),
    /** Undefined while it is not known, and for a video without a task. */
    taskOf: ({ taskId }: EditedVideo) => (taskId ? tasks.data?.get(taskId) : undefined),
    /** The one just chosen, before the server has agreed. */
    valueOf: (task: WorkspaceTaskRow) => (changing?.taskId === task.id ? changing.statusId : task.statusId),
    async change(task: WorkspaceTaskRow, statusId: string) {
      if (changing) return;
      setChanging({ taskId: task.id, statusId });
      try {
        await api.updateTask(task.id, { statusId, expectedRowVersion: task.rowVersion });
      } catch (error) {
        push({ message: statusRefusal(error), tone: "urgent" });
      } finally {
        // A list that cannot be read again says so itself; it must not hold the status back.
        await Promise.allSettled([
          queryClient.invalidateQueries({ queryKey: ["edited", projectId] }),
          queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        ]);
        setChanging(null);
      }
    },
  };
}

/** Does something to the videos of a project, says so, and reads them again. Rejects with what went wrong. */
export function useVideoChange(projectId: string) {
  const queryClient = useQueryClient();
  const { push } = useToast();
  const change = async (work: () => Promise<unknown>, done: string) => {
    try {
      await work();
      push({ message: done, tone: "success" });
    } finally {
      void queryClient.invalidateQueries({ queryKey: ["edited", projectId] });
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
    }
  };
  /** For what has no dialog to show a refusal in. */
  const changeNow = (work: () => Promise<unknown>, done: string, failure?: string) =>
    change(work, done).catch((error: unknown) => push({ message: errorCopy(error, failure), tone: "urgent" }));
  return { change, changeNow };
}
