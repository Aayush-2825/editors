/**
 * The caller of a command (ARCHITECTURE §5.2). Project memberships and client
 * grants are loaded into the `PolicyContext`, never embedded here: they change.
 */

export const MEMBER_ROLES = ["agency_owner", "project_manager", "editor", "scriptwriter"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export const SYSTEM_SERVICES = ["worker", "relay", "billing"] as const;
export type SystemService = (typeof SYSTEM_SERVICES)[number];

export interface MemberActor {
  readonly kind: "member";
  readonly userId: string;
  readonly workspaceId: string;
  readonly role: MemberRole;
  /** `workspace_members.permission_epoch` when the actor was loaded (§5.8). */
  readonly epoch: number;
}

/** A Better Auth organization member with role `client_reviewer`. */
export interface ClientActor {
  readonly kind: "client";
  readonly userId: string;
  readonly workspaceId: string;
  readonly clientId: string;
  readonly epoch: number;
}

/** A guest on one share link (D10). `emailVerified` stays false until the OTP flow (B6). */
export interface GuestActor {
  readonly kind: "guest";
  readonly guestId: string;
  readonly shareLinkId: string;
  readonly workspaceId: string;
  /** Lowercase, as stored in `guest_identities.email`. */
  readonly email: string;
  readonly emailVerified: boolean;
  /** Has the link but has not entered a name: view-only. */
  readonly anonymous?: boolean;
}

/**
 * A platform admin who is not a member of the workspace (D17). A platform admin
 * who is also a member is loaded as that member only.
 */
export interface PlatformAdminActor {
  readonly kind: "platform_admin";
  readonly userId: string;
  /** No tenant data without an active, consented, read-only support grant (Phase 7). */
  readonly supportGrantId?: string;
}

/** Workers, the outbox relay and billing. System commands skip `authorize` (§5.1). */
export interface SystemActor {
  readonly kind: "system";
  readonly service: SystemService;
  readonly workspaceId: string;
  readonly reason: string;
}

export type Actor = MemberActor | ClientActor | GuestActor | PlatformAdminActor | SystemActor;
export type ActorKind = Actor["kind"];

/** Owners and project managers: workspace-wide staff who run reviews (§5.5). */
export function isManager(actor: Actor): actor is MemberActor & {
  readonly role: "agency_owner" | "project_manager";
} {
  return actor.kind === "member" && (actor.role === "agency_owner" || actor.role === "project_manager");
}

/** The user id a reviewer seat or uploader column would hold, if any. */
export function actorUserId(actor: Actor): string | null {
  return actor.kind === "member" || actor.kind === "client" || actor.kind === "platform_admin"
    ? actor.userId
    : null;
}
