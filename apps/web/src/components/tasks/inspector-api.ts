/** What only the panel of a task asks the server (K2). */
import { apiRequest } from "@/lib/api-client";
import { fetchAll } from "@/lib/use-cursor-list";

/** Always the team's: a task has no other audience. */
export interface TaskComment {
  id: string;
  /** What it answers. An answer is not answered itself. */
  parentId: string | null;
  plainText: string | null;
  author: { name: string | null };
  createdAt: string;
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

export const addTaskComment = (taskId: string, body: { body: string; parentId?: string }) =>
  apiRequest<{ comment: TaskComment }>(commentsPath(taskId), { method: "POST", body: JSON.stringify(body) });
