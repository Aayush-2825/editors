import type { WorkflowSystemCategory } from "@repo/shared";
import { SET_BY_REVIEW } from "@/components/projects/task-move-errors";
import type { WorkflowStatusRow, WorkspaceTaskRow } from "@/lib/api-client";

/** Lanes that only the review flow puts a card into (ARCHITECTURE §4.3). */
export const REVIEW_LANES: readonly WorkflowSystemCategory[] = ["in_review", "changes_requested", "approved"];

export interface Refusal {
  /** For the lane, while a card is held. */
  lane: string;
  /** For a card that is let go there all the same. */
  drop: string;
}

const same = (words: string): Refusal => ({ lane: words, drop: words });

/**
 * Why a lane is sure not to take a card: what the review flow owns, and what the server's
 * `_perm` of the card leaves out. Anything else is asked, and the server has the last word.
 */
export function refusalOf(task: WorkspaceTaskRow, status: WorkflowStatusRow): Refusal | null {
  const [from, to] = [task.systemCategory, status.systemCategory];
  if (from === to) return null;
  if (REVIEW_LANES.includes(to)) return { lane: "Set by the review flow.", drop: SET_BY_REVIEW };
  const { actions = [], denied } = task._perm ?? {};
  if (to === "delivered" && !actions.includes("deliver")) {
    return same(denied?.deliver === "state" ? "Only an approved task can be delivered." : "Only a manager can deliver a task.");
  }
  if (to === "archived" && !actions.includes("archive")) return same("Only a manager can archive a task.");
  if (isReopening(task, status) && !actions.includes("reopen")) return same("Only a manager can reopen a task.");
  return null;
}

/** It takes back the delivery of the task's videos, so the server wants to be told why. */
export const isReopening = (task: WorkspaceTaskRow, status: WorkflowStatusRow) =>
  task.systemCategory === "delivered" && status.systemCategory === "in_progress";
