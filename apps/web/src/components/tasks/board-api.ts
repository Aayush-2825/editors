/** What only the board asks the server (HUB-PLAN §5.3). */
import type { ReviewStatus, TaskPriority } from "@repo/shared";
import { api, apiRequest, type WorkflowStatusRow, type WorkspaceTaskRow } from "@/lib/api-client";

export interface BoardTask extends WorkspaceTaskRow {
  /** Those of its videos that this person sees. */
  deliverables?: {
    count: number;
    latest: { versionNumber: number; reviewStatus: ReviewStatus; isClientVisible: boolean } | null;
  };
}

export interface Lane {
  tasks: BoardTask[];
  /** All of the lane's cards that this person sees, also those not read yet. */
  totalCount: number;
  hasMore: boolean;
  nextCursor: string | null;
  /** How many pages of it are here; one, when it is left out. */
  pages?: number;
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

export interface TaskFilter {
  projectId?: string;
  priority?: TaskPriority;
  assigneeId?: string;
  search?: string;
}

/** The next page of one lane, from where the board or the last page stopped. */
export const readLane = (statusId: string, filter: TaskFilter, cursor: string) =>
  apiRequest<Lane>(
    `/api/v1/workspace/tasks/kanban/columns/${encodeURIComponent(statusId)}?${new URLSearchParams({ ...filter, cursor })}`,
  );

/** A lane with its next page. A card that moved down between the two reads is kept once. */
export const longer = (lane: Lane, next: Lane): Lane => ({
  ...next,
  tasks: [...new Map([...lane.tasks, ...next.tasks].map((task) => [task.id, task])).values()],
  pages: (lane.pages ?? 1) + 1,
});

/** The board, each lane as long as it was in `before`. */
export async function readBoard(filter: TaskFilter, before: Board | undefined): Promise<Board> {
  const board = (await api.getKanbanBoard(filter)) as Board;
  const columns = await Promise.all(
    Object.entries(board.columns).map(async ([statusId, first]) => {
      let lane = first;
      const pages = before?.columns[statusId]?.pages ?? 1;
      while ((lane.pages ?? 1) < pages && lane.nextCursor) lane = longer(lane, await readLane(statusId, filter, lane.nextCursor));
      return [statusId, lane] as const;
    }),
  );
  return { ...board, columns: Object.fromEntries(columns) };
}

const post = (taskId: string, command: string, body: object) =>
  apiRequest<{ task: WorkspaceTaskRow }>(`/api/v1/workspace/tasks/${encodeURIComponent(taskId)}/${command}`, {
    method: "POST",
    body: JSON.stringify(body),
  });

/** To another lane: versioned. Without neighbours it goes to the end. */
export const transitionTask = (taskId: string, body: { toStatusId: string; expectedRowVersion: number; reason?: string } & Partial<Neighbours>) =>
  post(taskId, "transition", body);

/** Another place in its lane, which is no new version of the task. */
export const reorderTask = (taskId: string, body: Neighbours) => post(taskId, "reorder", body);
