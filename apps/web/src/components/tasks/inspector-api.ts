/** What only the panel of a task asks the server (K2). */
import { apiRequest } from "@/lib/api-client";
import type { Mention } from "@/lib/mentions";
import { fetchAll } from "@/lib/use-cursor-list";

/** Always the team's: a task has no other audience. */
export interface TaskComment {
  id: string;
  /** What it answers. An answer is not answered itself. */
  parentId: string | null;
  plainText: string | null;
  author: { name: string | null };
  createdAt: string;
  mentions?: Mention[];
}

const commentsPath = (taskId: string) => `/api/v1/workspace/tasks/${encodeURIComponent(taskId)}/comments`;

/** Every comment, however many: an answer may be pages away from what it answers. Oldest first. */
export const fetchTaskComments = (taskId: string, signal?: AbortSignal) =>
  fetchAll(
    ({ cursor, limit }) =>
      apiRequest<{ comments: TaskComment[]; nextCursor: string | null }>(
        `${commentsPath(taskId)}?${new URLSearchParams({ limit: String(limit), ...(cursor ? { cursor } : {}) })}`,
        { signal },
      ),
    (page) => page.comments,
    Number.POSITIVE_INFINITY,
  );

export const addTaskComment = (taskId: string, body: { body: string; parentId?: string; mentions?: string[] }) =>
  apiRequest<{ comment: TaskComment }>(commentsPath(taskId), { method: "POST", body: JSON.stringify(body) });

/** A file of the project that was added to a task. */
export interface TaskFile {
  id: string;
  name: string;
  sizeBytes: number;
  uploadedByName: string | null;
}

const filesPath = (projectId: string) => `/api/v1/workspace/projects/${encodeURIComponent(projectId)}/files`;

/** Refused (403) without `view_project_files` on the project, also for the caller's own task: never ask then. */
export const pageTaskFiles = (projectId: string, taskId: string, cursor: string | undefined, signal?: AbortSignal) =>
  apiRequest<{ files: TaskFile[]; nextCursor: string | null }>(
    `${filesPath(projectId)}?${new URLSearchParams({ taskId, ...(cursor ? { cursor } : {}) })}`,
    { signal },
  );

export const getTaskFileUrl = (projectId: string, fileId: string) =>
  apiRequest<{ url: string; fileName: string }>(`${filesPath(projectId)}/${encodeURIComponent(fileId)}/download`);
