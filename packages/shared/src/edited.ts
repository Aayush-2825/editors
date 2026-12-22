/** Section 1 of a project: its videos, planned and cut (FOLDERS-V2-AND-HIERARCHY-PLAN §7.5, §11). */
import { z } from "zod";
import { id, text } from "./input.js";
import { pageQuerySchema } from "./pagination.js";
import { WORKFLOW_SYSTEM_CATEGORIES, type WorkflowSystemCategory } from "./projects.js";

/** A video that has no version yet, and the task to make it. */
export const planVideoSchema = z.object({
  name: text(200),
  description: text(10_000).nullable().optional(),
  /** A user id, as on a task. */
  assigneeId: id.nullable().optional(),
  dueAt: z.string().datetime({ offset: true }).nullable().optional(),
  /** `folderName` of the video. */
  group: text(120).nullable().optional(),
});

export type PlanVideoInput = z.infer<typeof planVideoSchema>;

/** Characters of a task's description that the list gives. */
export const EDITED_DESCRIPTION_LENGTH = 200;

/** Where a video stands: a task's category, or approved inside and not sent to the client yet. */
export const EDITED_STATUSES = [...WORKFLOW_SYSTEM_CATEGORIES, "ready_to_send"] as const;
export type EditedStatus = WorkflowSystemCategory | "ready_to_send";

export const editedListQuerySchema = pageQuerySchema.extend({
  status: z.enum(EDITED_STATUSES).optional(),
  /** Of the task: `me`, a user id, or `none`. */
  assigneeId: id.optional(),
  group: text(120).optional(),
  sort: z.enum(["updated_desc", "name_asc"]).default("updated_desc"),
});

export interface EditedItem<Perm = unknown> {
  deliverableId: string;
  name: string;
  /** The start of the task's description. */
  description: string | null;
  group: string | null;
  posterUrl: string | null;
  durationMs: number | null;
  /** The current version or, before one is ready, the newest. Null: planned, not cut yet. */
  versionId: string | null;
  versionNumber: number | null;
  /**
   * The task's status, with the workspace's own label; without a task the review's, in the same words.
   * `ready_to_send` comes from the review, whatever the task says.
   */
  status: { source: "task" | "review"; key: EditedStatus; label: string };
  /** The task's assignee. */
  editor: { name: string } | null;
  client: { name: string } | null;
  dueAt: Date | null;
  taskId: string | null;
  _perm: Perm;
}
