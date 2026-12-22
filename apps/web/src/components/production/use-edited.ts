"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import { WORKFLOW_SYSTEM_CATEGORIES, type WorkflowSystemCategory } from "@repo/shared";
import { useToast, type StatusName } from "@/components/ui";
import { api } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";

/** Archived videos are not in the list of `/edited`, so there is nothing to filter for. */
export const VIDEO_STATUSES = WORKFLOW_SYSTEM_CATEGORIES.filter((status) => status !== "archived");

export const VIDEO_STATUS: Record<WorkflowSystemCategory, { label: string; status: StatusName }> = {
  backlog: { label: "Backlog", status: "neutral" },
  in_progress: { label: "In progress", status: "progress" },
  in_review: { label: "In review", status: "attention" },
  changes_requested: { label: "Changes requested", status: "urgent" },
  approved: { label: "Approved", status: "success" },
  delivered: { label: "Delivered", status: "success" },
  archived: { label: "Archived", status: "neutral" },
};

const URL_STATE = {
  status: parseAsStringLiteral(VIDEO_STATUSES),
  group: parseAsString,
  editor: parseAsStringLiteral(["me", "none"]),
  edited: parseAsStringLiteral(["grid", "list"]).withDefault("grid"),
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
    }
  };
  /** For what has no dialog to show a refusal in. */
  const changeNow = (work: () => Promise<unknown>, done: string, failure?: string) =>
    change(work, done).catch((error: unknown) => push({ message: errorCopy(error, failure), tone: "urgent" }));
  return { change, changeNow };
}
