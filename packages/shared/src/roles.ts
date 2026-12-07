import { z } from "zod";

export const WORKSPACE_ROLES = [
  "platform_admin",
  "agency_owner",
  "project_manager",
  "editor",
  "scriptwriter",
  "client_reviewer",
] as const;

export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

/**
 * The 5 tenant-scoped roles stored on `workspace_members`.
 * `platform_admin` is a global flag on `users.isPlatformAdmin`.
 */
export const TENANT_ROLES = [
  "agency_owner",
  "project_manager",
  "editor",
  "scriptwriter",
  "client_reviewer",
] as const;

export type TenantRole = (typeof TENANT_ROLES)[number];

export const INTERNAL_TENANT_ROLES = [
  "agency_owner",
  "project_manager",
  "editor",
  "scriptwriter",
] as const;

export type InternalTenantRole = (typeof INTERNAL_TENANT_ROLES)[number];

export const EMPLOYMENT_TYPES = [
  "in_house",
  "freelancer",
  "client_contact",
] as const;

export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

export const workspaceRoleSchema = z.enum(WORKSPACE_ROLES);
export const tenantRoleSchema = z.enum(TENANT_ROLES);
export const internalTenantRoleSchema = z.enum(INTERNAL_TENANT_ROLES);
export const employmentTypeSchema = z.enum(EMPLOYMENT_TYPES);

export function isTenantRole(role: string): role is TenantRole {
  return (TENANT_ROLES as readonly string[]).includes(role);
}

export function isInternalTenantRole(role: string): role is InternalTenantRole {
  return (INTERNAL_TENANT_ROLES as readonly string[]).includes(role);
}

export function isWorkspaceRole(role: string): role is WorkspaceRole {
  return (WORKSPACE_ROLES as readonly string[]).includes(role);
}

export function defaultEmploymentTypeForRole(role: TenantRole): EmploymentType {
  return role === "client_reviewer" ? "client_contact" : "in_house";
}

/**
 * Determines whether an actor with `inviterRole` (or global `isPlatformAdmin`)
 * may invite a user with `targetRole`.
 * - `platform_admin` and `agency_owner` can invite any tenant role.
 * - `project_manager` can invite `editor`, `scriptwriter`, and `client_reviewer`.
 */
export function canInviteRole(
  inviterRole: WorkspaceRole | null,
  targetRole: TenantRole,
  isPlatformAdmin = false,
): boolean {
  if (isPlatformAdmin || inviterRole === "platform_admin" || inviterRole === "agency_owner") {
    return true;
  }
  if (inviterRole === "project_manager") {
    return (
      targetRole === "editor" ||
      targetRole === "scriptwriter" ||
      targetRole === "client_reviewer"
    );
  }
  return false;
}

/**
 * Determines whether an actor can update/remove a member's role.
 * Only `platform_admin` or `agency_owner` may promote/demote `agency_owner` or `project_manager`.
 */
export function canUpdateMemberRole(
  actorRole: WorkspaceRole | null,
  targetCurrentRole: TenantRole,
  targetNextRole: TenantRole,
  isPlatformAdmin = false,
): boolean {
  if (isPlatformAdmin || actorRole === "platform_admin" || actorRole === "agency_owner") {
    return true;
  }
  if (actorRole === "project_manager") {
    const pmAllowed = new Set<TenantRole>(["editor", "scriptwriter", "client_reviewer"]);
    return pmAllowed.has(targetCurrentRole) && pmAllowed.has(targetNextRole);
  }
  return false;
}
