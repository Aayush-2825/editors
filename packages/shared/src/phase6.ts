import { mentionsSchema } from "./input.js";
import { z } from "zod";
import { text } from "./input.js";
import type { WorkspaceRole } from "./roles.js";
import { SCRIPT_HOOK_LENGTH, SCRIPT_MAX_DURATION_SECONDS, SCRIPT_PLATFORM_LENGTH, SCRIPT_PRODUCTION_STATUSES } from "./script-limits.js";
import { expectedRowVersionSchema } from "./statuses.js";

export const SCRIPT_VISIBILITIES = ["workspace", "project", "restricted"] as const;
export type ScriptVisibility = (typeof SCRIPT_VISIBILITIES)[number];

export const SCRIPT_APPROVAL_STATUSES = ["draft", "in_review", "approved"] as const;
export type ScriptApprovalStatus = (typeof SCRIPT_APPROVAL_STATUSES)[number];

export const SCRIPT_VERSION_REASONS = ["manual", "auto", "approval", "restore"] as const;
export type ScriptVersionReason = (typeof SCRIPT_VERSION_REASONS)[number];

/** What is planned with the script; null takes it away. */
const scriptPlanFields = {
  hook: text(SCRIPT_HOOK_LENGTH).nullable().optional(),
  targetPlatform: text(SCRIPT_PLATFORM_LENGTH).nullable().optional(),
  targetDurationSeconds: z.number().int().min(1).max(SCRIPT_MAX_DURATION_SECONDS).nullable().optional(),
};

export const createScriptSchema = z.object({
  title: z.string().trim().min(1).max(160),
  projectId: z.string().trim().min(1).nullable().optional(),
  visibility: z.enum(SCRIPT_VISIBILITIES).default("workspace"),
  allowedUserIds: z.array(z.string().trim().min(1)).max(50).optional(),
  plainText: z.string().max(100000).optional(),
  ...scriptPlanFields,
});
export type CreateScriptInput = z.infer<typeof createScriptSchema>;

export const updateScriptSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  projectId: z.string().trim().min(1).nullable().optional(),
  visibility: z.enum(SCRIPT_VISIBILITIES).optional(),
  allowedUserIds: z.array(z.string().trim().min(1)).max(50).optional(),
  // Known here only so that the route can refuse them (`carriesScriptContent`) and not drop them silently.
  yjsState: z.unknown().optional(),
  plainText: z.unknown().optional(),
  ...scriptPlanFields,
  /** `approved` is known here so that the route can say who sets it. */
  productionStatus: z.enum(SCRIPT_PRODUCTION_STATUSES).optional(),
  /** The present web app sends none; P4-B2 always does. */
  expectedRowVersion: expectedRowVersionSchema.optional(),
});
export type UpdateScriptInput = z.infer<typeof updateScriptSchema>;

/** The live server is the only writer of a script's content (SV1b): an update that sends any is refused. */
export const carriesScriptContent = (input: UpdateScriptInput) =>
  input.yjsState !== undefined || input.plainText !== undefined;

export const createScriptVersionSchema = z.object({
  label: z.string().trim().min(1).max(120),
  reason: z.enum(SCRIPT_VERSION_REASONS).default("manual"),
});

export const createScriptCommentSchema = z.object({
  blockId: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(2000),
  mentions: mentionsSchema,
});

export const approveScriptSchema = z.object({
  decision: z.enum(["approved", "changes_requested"]),
  note: z.string().trim().max(1000).optional(),
});

export const convertScriptToProjectSchema = z.object({
  projectName: z.string().trim().min(1).max(160).optional(),
  idempotencyKey: z.string().trim().min(8).max(128),
  sectionTitles: z.array(z.string().trim().min(1).max(160)).max(50).optional(),
});

export function canAccessScriptsArea(
  role: WorkspaceRole | null | undefined,
): boolean {
  return (
    role === "agency_owner" ||
    role === "project_manager" ||
    role === "scriptwriter" ||
    role === "editor"
  );
}

export function canEditScript(
  role: WorkspaceRole | null | undefined,
): boolean {
  return (
    role === "agency_owner" ||
    role === "project_manager" ||
    role === "scriptwriter"
  );
}

export function canViewScriptByVisibility(params: {
  role: WorkspaceRole | null | undefined;
  userId: string;
  visibility: ScriptVisibility;
  createdByUserId: string | null;
  allowedUserIds: string[];
  isAssignedToProject: boolean;
}): boolean {
  if (!canAccessScriptsArea(params.role)) {
    return false;
  }
  if (
    params.role === "agency_owner" ||
    params.role === "project_manager"
  ) {
    return true;
  }
  if (params.createdByUserId === params.userId) {
    return true;
  }
  if (params.visibility === "workspace") {
    return true;
  }
  if (params.visibility === "project") {
    return params.isAssignedToProject;
  }
  return params.allowedUserIds.includes(params.userId);
}
