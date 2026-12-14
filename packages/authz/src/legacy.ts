import type { WorkspaceRole } from "@repo/shared";

/**
 * Actor classes the `@repo/domain` transition tables name (§4), for a person
 * acting on one resource. Structurally the domain's `UserActorClass`.
 */
export type ResourceActorClass = "owner" | "pm" | "assignee" | "requester" | "platform_admin";

/** The classes a platform admin holds in the platform console (F11). */
export const PLATFORM_CONSOLE_CLASSES: readonly ResourceActorClass[] = Object.freeze([
  "platform_admin",
]);

/** The fields of today's `TenantContext` this mapping reads. */
export interface LegacyTenantActor {
  readonly userId: string;
  readonly role: WorkspaceRole;
  readonly isPlatformAdmin: boolean;
}

/**
 * Which domain actor classes the caller holds for one resource, from a
 * `TenantContext`. Moved here from `@repo/auth` unchanged, so routes keep
 * their behaviour until they switch to `authorize` (A5.3b):
 * - `agency_owner` → `owner`, `project_manager` → `pm`;
 * - the task's assignee → `assignee`; the payout's editor → `requester`;
 * - a platform admin acting inside a tenant → `platform_admin`, which no
 *   task or payout row accepts (D17).
 *
 * @deprecated Use `actorClassesFor(actor, subject)` with a loaded `Actor`. Removed in A5.3b.
 */
export function resolveActorClasses(
  context: LegacyTenantActor,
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
