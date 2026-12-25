import type { WorkflowSystemCategory } from "@repo/shared";
import { BACK_BY_ITSELF, REVIEW_LANES, SET_BY_REVIEW } from "@/components/projects/task-move-errors";
import type { WorkflowStatusRow, WorkspaceTaskRow } from "@/lib/api-client";

/**
 * Where people can take a card, by the lane it is in: the rows of the server's task machine
 * that are not the system's alone. `board-rules.test.ts` compares the two.
 */
const BY_HAND: Record<WorkflowSystemCategory, readonly WorkflowSystemCategory[]> = {
  backlog: ["in_progress", "archived"],
  in_progress: ["archived"],
  in_review: ["archived"],
  changes_requested: ["in_progress", "archived"],
  approved: ["delivered", "archived"],
  delivered: ["in_progress", "archived"],
  archived: ["backlog"],
};

export interface Refusal {
  /** For the lane, while a card is held. */
  lane: string;
  /** For a card that is let go there all the same. */
  drop: string;
}

const same = (words: string): Refusal => ({ lane: words, drop: words });

/**
 * Why a lane is sure not to take a card: what nobody can do, and what the server's `_perm`
 * of the card leaves out. Anything else is asked, and the server has the last word.
 */
export function refusalOf(task: WorkspaceTaskRow, status: WorkflowStatusRow): Refusal | null {
  const [from, to] = [task.systemCategory, status.systemCategory];
  if (from === to) return null;
  if (REVIEW_LANES.includes(to)) return { lane: "Set by the review flow.", drop: SET_BY_REVIEW };
  const { actions = [], denied } = task._perm ?? {};
  if (to === "delivered" && !actions.includes("deliver") && denied?.deliver !== "state") return same("Only a manager can deliver a task.");
  if (!BY_HAND[from].includes(to)) return impossible(from, to);
  if (to === "archived" && !actions.includes("archive")) return same("Only a manager can archive a task.");
  if (isReopening(task, status) && !actions.includes("reopen")) return same("Only a manager can reopen a task.");
  return null;
}

function impossible(from: WorkflowSystemCategory, to: WorkflowSystemCategory): Refusal {
  if (to === "delivered") return same("Only an approved task can be delivered.");
  if (to === "backlog") return same("Only an archived task can go back here.");
  if (from === "archived") return same("A manager has to restore an archived task first.");
  return { lane: "Goes back here by itself with a new version.", drop: BACK_BY_ITSELF };
}

/** It takes back the delivery of the task's videos, so the server wants to be told why. */
export const isReopening = (task: WorkspaceTaskRow, status: WorkflowStatusRow) =>
  task.systemCategory === "delivered" && status.systemCategory === "in_progress";
