import { WORKFLOW_SYSTEM_CATEGORIES, type WorkflowSystemCategory } from "@repo/shared";
import { actorMatches, type Actor } from "../actors.js";
import { InvalidTransitionError } from "../errors.js";
import { defineMachine, fail, pass, type Guard } from "../machine.js";
import type { VersionReviewStatus } from "./version-review.js";

/** §4.3: the task machine runs on system categories, not on status rows. */
export type TaskCategory = WorkflowSystemCategory;
export const TASK_CATEGORIES: readonly TaskCategory[] = WORKFLOW_SYSTEM_CATEGORIES;

export const TASK_COMMANDS = [
  "start",
  "open_review",
  "request_changes",
  "resume",
  "return_to_progress",
  "approve",
  "deliver",
  "reopen",
  "archive",
  "restore",
] as const;
export type TaskCommand = (typeof TASK_COMMANDS)[number];

export interface TaskContext {
  /** Other review requests still open on the task's deliverables. */
  readonly otherOpenRequests?: number;
  /** Required by Reopen (audited). */
  readonly reason?: string;
}

type Ctx = TaskContext | undefined;

const noOtherOpenRequest: Guard<Ctx> = (context) => {
  if (context?.otherOpenRequests === undefined) return fail("open_request_count_required");
  return context.otherOpenRequests === 0 ? pass : fail("another_request_open");
};

const reasonGiven: Guard<Ctx> = (context) =>
  context?.reason?.trim() ? pass : fail("reason_required");

const MANAGERS = ["pm", "owner"] as const;

export const taskMachine = defineMachine<TaskCategory, TaskCommand, Ctx>({
  name: "task",
  states: TASK_CATEGORIES,
  commands: TASK_COMMANDS,
  initial: "backlog",
  terminal: [],
  transitions: [
    // Also automatic on the first upload.
    {
      from: "backlog",
      to: "in_progress",
      command: "start",
      actors: ["system", "assignee", ...MANAGERS],
    },
    // A review request opened on a deliverable of the task. The rows from
    // changes_requested and approved are reached only through recompute.
    {
      from: ["in_progress", "changes_requested", "approved"],
      to: "in_review",
      command: "open_review",
      actors: ["system"],
      flow: "request_review",
    },
    // A request completed changes_requested while no other request is open.
    {
      from: "in_review",
      to: "changes_requested",
      command: "request_changes",
      actors: ["system"],
      guard: noOtherOpenRequest,
    },
    // Also automatic on a new upload.
    {
      from: "changes_requested",
      to: "in_progress",
      command: "resume",
      actors: ["system", "assignee", ...MANAGERS],
    },
    // Recompute rule 4: request cancelled/superseded, or new version or deliverable on an approved task.
    {
      from: ["in_review", "approved"],
      to: "in_progress",
      command: "return_to_progress",
      actors: ["system"],
    },
    // Recompute rule 3: every deliverable's current version is approved.
    {
      from: ["in_review", "in_progress", "changes_requested"],
      to: "approved",
      command: "approve",
      actors: ["system"],
    },
    { from: "approved", to: "delivered", command: "deliver", actors: MANAGERS, effects: ["audit"] },
    {
      from: "delivered",
      to: "in_progress",
      command: "reopen",
      actors: MANAGERS,
      guard: reasonGiven,
      effects: ["audit"],
    },
    {
      from: ["backlog", "in_progress", "in_review", "changes_requested", "approved", "delivered"],
      to: "archived",
      command: "archive",
      actors: MANAGERS,
      effects: ["audit"],
    },
    { from: "archived", to: "backlog", command: "restore", actors: MANAGERS, effects: ["audit"] },
  ],
});

/**
 * Categories where moving a task between two status rows of the same category
 * is a manager decision. In the others, anyone who may edit tasks may do it.
 */
export const MANAGER_ONLY_SAME_CATEGORY: readonly TaskCategory[] = [
  "in_review",
  "approved",
  "delivered",
  "archived",
];

/**
 * A move between two workflow status rows of the same category is not a row
 * of the task table (the category does not change), but in a manager-only
 * category it still needs a PM or owner. Throws `INVALID_TRANSITION` with
 * `command: "move"` and `reason: "actor_not_allowed"` otherwise.
 */
export function assertSameCategoryMove(category: TaskCategory, actor: Actor): void {
  if (!MANAGER_ONLY_SAME_CATEGORY.includes(category)) return;
  if (actorMatches(actor, MANAGERS)) return;
  throw new InvalidTransitionError({
    machine: taskMachine.name,
    from: category,
    to: category,
    command: "move",
    allowed: taskMachine.allowedCommands(category, actor),
    reason: "actor_not_allowed",
  });
}

export interface RecomputeDeliverable {
  readonly hasOpenRequest: boolean;
  /** Review status of the deliverable's current version; null before the first version. */
  readonly currentVersionReviewStatus: VersionReviewStatus | null;
}

export interface RecomputeInput {
  readonly category: TaskCategory;
  readonly deliverables: readonly RecomputeDeliverable[];
}

export interface RecomputeResult {
  readonly to: TaskCategory;
  readonly command: TaskCommand;
}

const UNTOUCHED: readonly TaskCategory[] = ["backlog", "delivered", "archived"];

/**
 * §4.3 `recomputeTaskStatus`. Returns the system move to make, or null when
 * the category stays. Never produces `changes_requested`: only the
 * completion of a request does that.
 */
export function recomputeTaskStatus(input: RecomputeInput): RecomputeResult | null {
  const { category, deliverables } = input;
  if (UNTOUCHED.includes(category)) return null;
  if (deliverables.length === 0) return null;

  let target: TaskCategory | null = null;
  if (deliverables.some((deliverable) => deliverable.hasOpenRequest)) {
    target = "in_review";
  } else if (
    deliverables.every((deliverable) => deliverable.currentVersionReviewStatus === "approved")
  ) {
    target = "approved";
  } else if (category === "in_review" || category === "approved") {
    target = "in_progress";
  }
  if (target === null || target === category) return null;

  const row = taskMachine
    .transitionsBetween(category, target)
    .find((candidate) => candidate.actors.includes("system"));
  if (!row) throw new Error(`recompute: no system row ${category} -> ${target}`);
  return { to: target, command: row.command };
}

export interface WorkflowStatusRow {
  readonly id: string;
  readonly category: TaskCategory;
  readonly position: number;
}

/**
 * §4.3 status-row choice for a system move: keep the current row when the
 * task is already in the target category, otherwise the lowest-`position`
 * status of that category (ties by id). Null when the workflow has none.
 */
export function chooseStatusRow(
  current: { readonly statusId: string; readonly category: TaskCategory },
  target: TaskCategory,
  statuses: readonly WorkflowStatusRow[],
): string | null {
  if (current.category === target) return current.statusId;
  const [first] = statuses
    .filter((status) => status.category === target)
    .sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return first?.id ?? null;
}
