/**
 * Who is calling, and the grants that scope them (ARCHITECTURE §5.2, §5.4).
 * One query per request: the grants are cached on the actor object, so every
 * later `loadPolicyContext` for the same request reuses them.
 */
import {
  and,
  clientProjectAccess,
  eq,
  gt,
  guestIdentities,
  guestSessions,
  inArray,
  isNull,
  projectMemberAssignments,
  tasks,
  workspaceMembers,
  type ScopedRepository,
} from "@repo/db";
import { MEMBER_ROLES, type Actor, type GuestActor, type MemberRole } from "../actor.js";

/** Roles whose access is scoped by project assignments and assigned tasks (§5.6). */
const TASK_SCOPED_ROLES: MemberRole[] = ["editor", "scriptwriter"];

export interface Grants {
  /** `null`: workspace-wide (owners and project managers). */
  readonly memberProjectIds: ReadonlySet<string> | null;
  readonly assignedTaskIds: ReadonlySet<string>;
  readonly taskProjectIds: ReadonlySet<string>;
}

export const NO_GRANTS: Grants = Object.freeze({
  memberProjectIds: new Set<string>(),
  assignedTaskIds: new Set<string>(),
  taskProjectIds: new Set<string>(),
});

const grantsByActor = new WeakMap<Actor, Grants>();

export function cachedGrants(actor: Actor): Grants | undefined {
  return grantsByActor.get(actor);
}

export interface SessionUser {
  readonly userId: string;
  readonly isPlatformAdmin?: boolean;
}

/**
 * The actor a signed-in user is in the repository's workspace, or `null` when
 * they have no access to it. A member who is also a platform admin is loaded
 * as that member (D17). A client reviewer whose client was removed has none.
 */
export async function loadActor(repo: ScopedRepository, user: SessionUser): Promise<Actor | null> {
  const rows = await repo
    .select({
      role: workspaceMembers.role,
      epoch: workspaceMembers.permissionEpoch,
      clientId: workspaceMembers.clientId,
      assignedProjectId: projectMemberAssignments.projectId,
      grantedProjectId: clientProjectAccess.projectId,
      taskId: tasks.id,
      taskProjectId: tasks.projectId,
    })
    .from(workspaceMembers)
    .leftJoin(projectMemberAssignments, eq(projectMemberAssignments.memberId, workspaceMembers.id))
    .leftJoin(clientProjectAccess, eq(clientProjectAccess.memberId, workspaceMembers.id))
    .leftJoin(
      tasks,
      and(eq(tasks.assigneeId, workspaceMembers.userId), inArray(workspaceMembers.role, TASK_SCOPED_ROLES)),
    )
    .where(eq(workspaceMembers.userId, user.userId));

  const [membership] = rows;
  const { workspaceId } = repo;
  if (!membership) {
    return user.isPlatformAdmin ? { kind: "platform_admin", userId: user.userId } : null;
  }

  const ids = (pick: (row: (typeof rows)[number]) => string | null) =>
    new Set(rows.map(pick).filter((id): id is string => id !== null));
  const { epoch } = membership;

  if (membership.role === "client_reviewer") {
    if (membership.clientId === null) return null;
    const actor: Actor = { kind: "client", userId: user.userId, workspaceId, clientId: membership.clientId, epoch };
    grantsByActor.set(actor, { ...NO_GRANTS, memberProjectIds: ids((r) => r.grantedProjectId) });
    return actor;
  }

  const role = MEMBER_ROLES.find((r) => r === membership.role);
  if (!role) return null;
  const actor: Actor = { kind: "member", userId: user.userId, workspaceId, role, epoch };
  grantsByActor.set(
    actor,
    TASK_SCOPED_ROLES.includes(role)
      ? {
          memberProjectIds: ids((r) => r.assignedProjectId),
          assignedTaskIds: ids((r) => r.taskId),
          taskProjectIds: ids((r) => r.taskProjectId),
        }
      : { ...NO_GRANTS, memberProjectIds: null },
  );
  return actor;
}

/**
 * Whoever holds a link without a passcode, before entering a name: a view-only
 * guest under the same link rules (expiry, revocation, scope, permissions).
 */
export function anonymousGuest(repo: ScopedRepository, shareLinkId: string): GuestActor {
  return {
    kind: "guest",
    guestId: "",
    shareLinkId,
    workspaceId: repo.workspaceId,
    email: "",
    emailVerified: false,
    anonymous: true,
  };
}

/**
 * The guest behind a signed guest session (D10), or `null` when the identity is
 * not on that link. Whether the link still works is decided by `authorize`.
 */
export async function loadGuestActor(
  repo: ScopedRepository,
  session: { readonly sessionId: string; readonly shareLinkId: string },
): Promise<GuestActor | null> {
  const [identity] = await repo
    .select({ guestId: guestIdentities.id, email: guestIdentities.email, verifiedAt: guestSessions.verifiedAt })
    .from(guestSessions)
    .innerJoin(guestIdentities, eq(guestIdentities.id, guestSessions.guestIdentityId))
    .where(
      and(
        eq(guestSessions.id, session.sessionId),
        eq(guestSessions.shareLinkId, session.shareLinkId),
        isNull(guestSessions.revokedAt),
        gt(guestSessions.expiresAt, new Date()),
      ),
    );
  if (!identity) return null;
  return {
    kind: "guest",
    guestId: identity.guestId,
    shareLinkId: session.shareLinkId,
    workspaceId: repo.workspaceId,
    email: identity.email,
    emailVerified: identity.verifiedAt !== null,
  };
}
