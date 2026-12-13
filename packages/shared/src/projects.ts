import { z } from "zod";
import type { WorkspaceRole } from "./roles.js";
import { expectedRowVersionSchema } from "./statuses.js";

export const WORKFLOW_SYSTEM_CATEGORIES = [
  "backlog",
  "in_progress",
  "in_review",
  "changes_requested",
  "approved",
  "delivered",
  "archived",
] as const;

export type WorkflowSystemCategory = (typeof WORKFLOW_SYSTEM_CATEGORIES)[number];
export const workflowSystemCategorySchema = z.enum(WORKFLOW_SYSTEM_CATEGORIES);

export const RESTRICTED_EDITOR_CATEGORIES: readonly WorkflowSystemCategory[] = [
  "approved",
  "delivered",
  "archived",
];

export const TASK_PRIORITIES = ["low", "medium", "high", "urgent"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export const taskPrioritySchema = z.enum(TASK_PRIORITIES);

export const PROJECT_STATUSES = [
  "active",
  "on_hold",
  "completed",
  "archived",
] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
export const projectStatusSchema = z.enum(PROJECT_STATUSES);

export const CUSTOM_FIELD_TYPES = [
  "text",
  "number",
  "select",
  "date",
  "boolean",
  "url",
] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];
export const customFieldTypeSchema = z.enum(CUSTOM_FIELD_TYPES);

export interface DefaultWorkflowStatusTemplate {
  label: string;
  systemCategory: WorkflowSystemCategory;
  color: string;
  position: number;
  isDefault: boolean;
}

export const DEFAULT_WORKFLOW_STATUSES: readonly DefaultWorkflowStatusTemplate[] = [
  {
    label: "Backlog",
    systemCategory: "backlog",
    color: "#6b7280",
    position: 0,
    isDefault: true,
  },
  {
    label: "In Progress",
    systemCategory: "in_progress",
    color: "#3b82f6",
    position: 1,
    isDefault: false,
  },
  {
    label: "In Review",
    systemCategory: "in_review",
    color: "#8b5cf6",
    position: 2,
    isDefault: false,
  },
  {
    label: "Changes Requested",
    systemCategory: "changes_requested",
    color: "#f59e0b",
    position: 3,
    isDefault: false,
  },
  {
    label: "Approved",
    systemCategory: "approved",
    color: "#22c55e",
    position: 4,
    isDefault: false,
  },
  {
    label: "Delivered",
    systemCategory: "delivered",
    color: "#14b8a6",
    position: 5,
    isDefault: false,
  },
  {
    label: "Archived",
    systemCategory: "archived",
    color: "#52525b",
    position: 6,
    isDefault: false,
  },
] as const;

/**
 * Checks whether an actor can create/edit/delete projects, clients, or workflow statuses.
 */
export function canManageProjectsAndWorkflow(
  role: WorkspaceRole | null,
  isPlatformAdmin = false,
): boolean {
  if (isPlatformAdmin) return true;
  return (
    role === "platform_admin" ||
    role === "agency_owner" ||
    role === "project_manager"
  );
}

/**
 * Checks whether an actor can create or edit internal workspace tasks.
 * `client_reviewer` cannot mutate Kanban tasks directly.
 */
export function canMutateTasks(
  role: WorkspaceRole | null,
  isPlatformAdmin = false,
): boolean {
  if (isPlatformAdmin) return true;
  return (
    role === "platform_admin" ||
    role === "agency_owner" ||
    role === "project_manager" ||
    role === "editor" ||
    role === "scriptwriter"
  );
}

/**
 * Server-side transition guard:
 * - `client_reviewer` cannot transition tasks between workflow categories.
 * - `editor` and `scriptwriter` cannot move tasks into OR out of
 *   `approved`, `delivered`, or `archived`.
 * - `platform_admin`, `agency_owner`, and `project_manager` can transition any category.
 */
export function canTransitionTaskCategory(
  role: WorkspaceRole | null,
  fromCategory: WorkflowSystemCategory,
  toCategory: WorkflowSystemCategory,
  isPlatformAdmin = false,
): boolean {
  if (isPlatformAdmin) return true;
  if (
    role === "platform_admin" ||
    role === "agency_owner" ||
    role === "project_manager"
  ) {
    return true;
  }
  if (role === "editor" || role === "scriptwriter") {
    if (
      RESTRICTED_EDITOR_CATEGORIES.includes(fromCategory) ||
      RESTRICTED_EDITOR_CATEGORIES.includes(toCategory)
    ) {
      return false;
    }
    return true;
  }
  return false;
}

const isoDatetimeNullableSchema = z
  .string()
  .datetime({ offset: true })
  .nullable()
  .optional();

export const createProjectSchema = z.object({
  name: z.string().trim().min(1).max(140),
  description: z.string().trim().max(4000).nullable().optional(),
  clientId: z.string().trim().min(1).nullable().optional(),
  status: projectStatusSchema.default("active"),
  dueAt: isoDatetimeNullableSchema,
});

export type CreateProjectInput = z.infer<typeof createProjectSchema>;

export const updateProjectSchema = z.object({
  name: z.string().trim().min(1).max(140).optional(),
  description: z.string().trim().max(4000).nullable().optional(),
  clientId: z.string().trim().min(1).nullable().optional(),
  status: projectStatusSchema.optional(),
  dueAt: isoDatetimeNullableSchema,
});

export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;

export const createWorkflowStatusSchema = z.object({
  label: z.string().trim().min(1).max(60),
  systemCategory: workflowSystemCategorySchema,
  color: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/, "Color must be a 6-digit hex code.")
    .default("#6b7280"),
  position: z.number().int().min(0).max(1000).optional(),
  isDefault: z.boolean().optional(),
});

export type CreateWorkflowStatusInput = z.infer<typeof createWorkflowStatusSchema>;

export const updateWorkflowStatusSchema = z.object({
  label: z.string().trim().min(1).max(60).optional(),
  color: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/, "Color must be a 6-digit hex code.")
    .optional(),
  position: z.number().int().min(0).max(1000).optional(),
  isDefault: z.boolean().optional(),
});

export type UpdateWorkflowStatusInput = z.infer<typeof updateWorkflowStatusSchema>;

export const createTaskSchema = z.object({
  projectId: z.string().trim().min(1),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(10000).nullable().optional(),
  statusId: z.string().trim().min(1).optional(),
  assigneeId: z.string().trim().min(1).nullable().optional(),
  priority: taskPrioritySchema.default("medium"),
  dueAt: isoDatetimeNullableSchema,
  customFields: z
    .record(z.string().trim().min(1), z.union([z.string(), z.number(), z.boolean(), z.null()]))
    .optional(),
});

export type CreateTaskInput = z.infer<typeof createTaskSchema>;

/** Required by `reopen` (delivered → in progress); audited. */
const transitionReasonSchema = z.string().trim().min(1).max(500).optional();

/**
 * A `statusId` here is a state change (§6.6): it needs `expectedRowVersion`.
 * Other fields are plain edits and are not versioned in A3.2.
 */
export const updateTaskSchema = z
  .object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(10000).nullable().optional(),
  statusId: z.string().trim().min(1).optional(),
  expectedRowVersion: expectedRowVersionSchema.optional(),
  reason: transitionReasonSchema,
  assigneeId: z.string().trim().min(1).nullable().optional(),
  priority: taskPrioritySchema.optional(),
  dueAt: isoDatetimeNullableSchema,
  position: z.number().int().min(0).optional(),
  customFields: z
    .record(z.string().trim().min(1), z.union([z.string(), z.number(), z.boolean(), z.null()]))
    .optional(),
  })
  .refine((body) => body.statusId === undefined || body.expectedRowVersion !== undefined, {
    message: "expectedRowVersion is required when statusId is set.",
    path: ["expectedRowVersion"],
  });

export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;

/**
 * Kanban drop. A drop into the task's current status is a position-only
 * reorder: `expectedRowVersion` is not checked and the version is not bumped.
 */
export const moveTaskSchema = z.object({
  statusId: z.string().trim().min(1),
  position: z.number().int().min(0).default(0),
  expectedRowVersion: expectedRowVersionSchema,
  reason: transitionReasonSchema,
});

export type MoveTaskInput = z.infer<typeof moveTaskSchema>;

export const taskListQuerySchema = z.object({
  projectId: z.string().trim().min(1).optional(),
  statusId: z.string().trim().min(1).optional(),
  assigneeId: z.string().trim().min(1).optional(),
  priority: taskPrioritySchema.optional(),
  search: z.string().trim().max(120).optional(),
  cursor: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type TaskListQuery = z.infer<typeof taskListQuerySchema>;

export const kanbanBoardQuerySchema = z.object({
  projectId: z.string().trim().min(1).optional(),
  assigneeId: z.string().trim().min(1).optional(),
  priority: taskPrioritySchema.optional(),
  search: z.string().trim().max(120).optional(),
  limitPerColumn: z.coerce.number().int().min(1).max(100).default(50),
});

export type KanbanBoardQuery = z.infer<typeof kanbanBoardQuerySchema>;

export const createCustomFieldDefinitionSchema = z.object({
  name: z.string().trim().min(1).max(80),
  key: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^[a-z][a-z0-9_]*$/, "Key must be lowercase snake_case."),
  fieldType: customFieldTypeSchema,
  options: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
  isRequired: z.boolean().default(false),
});

export type CreateCustomFieldDefinitionInput = z.infer<
  typeof createCustomFieldDefinitionSchema
>;
