import type { TenantContext } from "@repo/db";
import { isWorkspaceWritable, type WorkspaceRole } from "@repo/shared";

export type AuthPolicyErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "PLATFORM_ADMIN_REQUIRED"
  | "WORKSPACE_NOT_FOUND"
  | "WORKSPACE_READ_ONLY"
  | "WORKSPACE_SUSPENDED"
  | "CLIENT_SCOPE_DENIED";

export class AuthPolicyError extends Error {
  public readonly statusCode: number;
  public readonly code: AuthPolicyErrorCode;

  constructor(statusCode: number, code: AuthPolicyErrorCode, message: string) {
    super(message);
    this.name = "AuthPolicyError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface PlatformActor {
  userId: string;
  isPlatformAdmin: boolean;
}

/**
 * Checks whether a resolved tenant context satisfies one of the allowed roles.
 */
export function hasRole(
  context: Pick<TenantContext, "role" | "isPlatformAdmin">,
  allowed: readonly WorkspaceRole[],
): boolean {
  if (allowed.includes(context.role)) {
    return true;
  }
  return context.isPlatformAdmin && allowed.includes("platform_admin");
}

/**
 * Requires a global platform admin flag (`users.is_platform_admin = true`).
 */
export function requirePlatformAdmin(
  actor: PlatformActor | null | undefined,
): asserts actor is PlatformActor & { isPlatformAdmin: true } {
  if (!actor) {
    throw new AuthPolicyError(401, "UNAUTHORIZED", "Authentication required.");
  }
  if (!actor.isPlatformAdmin) {
    throw new AuthPolicyError(
      403,
      "PLATFORM_ADMIN_REQUIRED",
      "Platform administrator privileges required.",
    );
  }
}

/**
 * Requires an authenticated member of the active tenant workspace (rejecting suspended workspaces).
 */
export function requireWorkspaceMember(
  context: TenantContext | null | undefined,
  allowed?: readonly WorkspaceRole[],
): asserts context is TenantContext {
  if (!context) {
    throw new AuthPolicyError(401, "UNAUTHORIZED", "Workspace membership required.");
  }
  if (context.workspaceStatus === "suspended") {
    throw new AuthPolicyError(403, "WORKSPACE_SUSPENDED", "Workspace is suspended.");
  }
  if (allowed && !hasRole(context, allowed)) {
    throw new AuthPolicyError(
      403,
      "FORBIDDEN",
      "You do not have permission to perform this action.",
    );
  }
}

/**
 * Requires a writable workspace (`active` or `past_due`); rejects `read_only`
 * and `suspended` workspaces on mutations. Commands on the §5.7 allowlist
 * (for example share-link revoke) check the domain flag instead.
 */
export function requireActiveWritableWorkspace(
  context: TenantContext | null | undefined,
  allowed?: readonly WorkspaceRole[],
): asserts context is TenantContext {
  requireWorkspaceMember(context, allowed);
  if (!isWorkspaceWritable(context.workspaceStatus)) {
    throw new AuthPolicyError(
      403,
      "WORKSPACE_READ_ONLY",
      "Workspace is in read-only mode due to billing grace period.",
    );
  }
}

export interface ClientScopeTarget {
  clientId?: string | null;
  projectId?: string | null;
  requireExplicitProjectAllowlist?: boolean;
}

/**
 * Enforces `client_reviewer` isolation:
 * - Must have a bound `clientId` on `workspace_members`.
 * - Target `clientId` (if provided) must match `context.clientId`.
 * - Target `projectId` (if provided) must be in `context.allowedProjectIds` whenever
 *   an allowlist exists (or when `requireExplicitProjectAllowlist` is true).
 */
export function assertClientScope(
  context: TenantContext,
  target: ClientScopeTarget,
): void {
  if (context.role !== "client_reviewer") {
    return;
  }

  if (!context.clientId) {
    throw new AuthPolicyError(
      403,
      "CLIENT_SCOPE_DENIED",
      "Client reviewer account is missing a client binding.",
    );
  }

  if (target.clientId !== undefined && target.clientId !== context.clientId) {
    throw new AuthPolicyError(
      403,
      "CLIENT_SCOPE_DENIED",
      "Cross-client access is denied.",
    );
  }

  if (target.projectId !== undefined && target.projectId !== null) {
    const hasAllowlist = context.allowedProjectIds.length > 0;
    if (
      (hasAllowlist || target.requireExplicitProjectAllowlist) &&
      !context.allowedProjectIds.includes(target.projectId)
    ) {
      throw new AuthPolicyError(
        403,
        "CLIENT_SCOPE_DENIED",
        "Client reviewer does not have access to this project.",
      );
    }
  }
}

/**
 * Actor classes the `@repo/domain` transition tables name (§4), for a person
 * acting on one resource. Structurally the domain's `UserActorClass`.
 */
export type ResourceActorClass = "owner" | "pm" | "assignee" | "requester" | "platform_admin";

/** The classes a platform admin holds in the platform console (F11). */
export const PLATFORM_CONSOLE_CLASSES: readonly ResourceActorClass[] = Object.freeze([
  "platform_admin",
]);

/**
 * Which domain actor classes the caller holds for one resource. Until
 * `@repo/authz` lands (A5) this is the single place that maps workspace roles
 * to actor classes, so no handler checks a role itself:
 * - `agency_owner` → `owner`, `project_manager` → `pm`;
 * - the task's assignee → `assignee`; the payout's editor → `requester`;
 * - a platform admin acting inside a tenant → `platform_admin`, which no
 *   task or payout row accepts (D17).
 */
export function resolveActorClasses(
  context: Pick<TenantContext, "userId" | "role" | "isPlatformAdmin">,
  resource: { readonly assigneeId?: string | null; readonly requesterId?: string | null } = {},
): ResourceActorClass[] {
  const classes: ResourceActorClass[] = [];
  if (context.role === "agency_owner") classes.push("owner");
  if (context.role === "project_manager") classes.push("pm");
  if (resource.assigneeId && resource.assigneeId === context.userId) classes.push("assignee");
  if (resource.requesterId && resource.requesterId === context.userId) classes.push("requester");
  if (context.isPlatformAdmin || context.role === "platform_admin") classes.push("platform_admin");
  return classes;
}
