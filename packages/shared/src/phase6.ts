import { z } from "zod";
import type { WorkspaceRole } from "./roles.js";

export const SCRIPT_VISIBILITIES = ["workspace", "project", "restricted"] as const;
export type ScriptVisibility = (typeof SCRIPT_VISIBILITIES)[number];

export const SCRIPT_APPROVAL_STATUSES = ["draft", "in_review", "approved"] as const;
export type ScriptApprovalStatus = (typeof SCRIPT_APPROVAL_STATUSES)[number];

export const SCRIPT_VERSION_REASONS = ["manual", "auto", "approval", "restore"] as const;
export type ScriptVersionReason = (typeof SCRIPT_VERSION_REASONS)[number];

export const createScriptSchema = z.object({
  title: z.string().trim().min(1).max(160),
  projectId: z.string().trim().min(1).nullable().optional(),
  visibility: z.enum(SCRIPT_VISIBILITIES).default("workspace"),
  allowedUserIds: z.array(z.string().trim().min(1)).max(50).optional(),
  plainText: z.string().max(100000).optional(),
});
export type CreateScriptInput = z.infer<typeof createScriptSchema>;

export const updateScriptSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  projectId: z.string().trim().min(1).nullable().optional(),
  visibility: z.enum(SCRIPT_VISIBILITIES).optional(),
  allowedUserIds: z.array(z.string().trim().min(1)).max(50).optional(),
  yjsState: z.string().max(2_000_000).optional(),
  plainText: z.string().max(100_000).optional(),
  approvalStatus: z.enum(SCRIPT_APPROVAL_STATUSES).optional(),
});
export type UpdateScriptInput = z.infer<typeof updateScriptSchema>;

export const createScriptVersionSchema = z.object({
  label: z.string().trim().min(1).max(120),
  reason: z.enum(SCRIPT_VERSION_REASONS).default("manual"),
});

export const createScriptCommentSchema = z.object({
  blockId: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(2000),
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
  isPlatformAdmin = false,
): boolean {
  return (
    isPlatformAdmin ||
    role === "agency_owner" ||
    role === "project_manager" ||
    role === "scriptwriter" ||
    role === "editor"
  );
}

export function canCreateScript(
  role: WorkspaceRole | null | undefined,
  isPlatformAdmin = false,
): boolean {
  return (
    isPlatformAdmin ||
    role === "agency_owner" ||
    role === "project_manager" ||
    role === "scriptwriter"
  );
}

export function canEditScript(
  role: WorkspaceRole | null | undefined,
  isPlatformAdmin = false,
): boolean {
  return (
    isPlatformAdmin ||
    role === "agency_owner" ||
    role === "project_manager" ||
    role === "scriptwriter"
  );
}

export function canApproveScript(
  role: WorkspaceRole | null | undefined,
  isPlatformAdmin = false,
): boolean {
  return isPlatformAdmin || role === "agency_owner" || role === "project_manager";
}

export function canConvertScriptToProject(
  role: WorkspaceRole | null | undefined,
  isPlatformAdmin = false,
): boolean {
  return isPlatformAdmin || role === "agency_owner" || role === "project_manager";
}

export function canViewScriptByVisibility(params: {
  role: WorkspaceRole | null | undefined;
  isPlatformAdmin: boolean;
  userId: string;
  visibility: ScriptVisibility;
  createdByUserId: string | null;
  allowedUserIds: string[];
  isAssignedToProject: boolean;
}): boolean {
  if (!canAccessScriptsArea(params.role, params.isPlatformAdmin)) {
    return false;
  }
  if (
    params.isPlatformAdmin ||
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
