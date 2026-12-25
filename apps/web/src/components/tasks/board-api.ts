/** What only the board asks the server (HUB-PLAN §5.3). */
import { apiRequest, type WorkflowStatusRow, type WorkspaceTaskRow } from "@/lib/api-client";

export interface Lane {
  tasks: WorkspaceTaskRow[];
  /** All of the lane's cards that this person sees, also those not read yet. */
  totalCount: number;
  hasMore: boolean;
  nextCursor: string | null;
}
export interface Board {
  statuses: WorkflowStatusRow[];
  columns: Record<string, Lane>;
}

/** The card it lands under and the one it lands above; `null` is that end of what is shown. */
export interface Neighbours {
  afterId: string | null;
  beforeId: string | null;
}

const post = (taskId: string, command: string, body: object) =>
  apiRequest<{ task: WorkspaceTaskRow }>(`/api/v1/workspace/tasks/${encodeURIComponent(taskId)}/${command}`, {
    method: "POST",
    body: JSON.stringify(body),
  });

/** To another lane: versioned. Without neighbours it goes to the end. */
export const transitionTask = (taskId: string, body: { toStatusId: string; expectedRowVersion: number } & Partial<Neighbours>) =>
  post(taskId, "transition", body);

/** Another place in its lane, which is no new version of the task. */
export const reorderTask = (taskId: string, body: Neighbours) => post(taskId, "reorder", body);
