/**
 * Who could be given a seat on a new review request (§4.2, §5.8): everyone in
 * the workspace with a live account, each judged by `seatEligible` itself, so
 * the list cannot drift from what a request accepts. One query whatever the
 * number of people.
 */
import {
  and,
  clientProjectAccess,
  eq,
  isNull,
  users,
  workspaceMembers,
  type ScopedRepository,
} from "@repo/db";
import type { ReviewerCandidate, ReviewStageValue } from "@repo/shared";
import { MEMBER_ROLES, type Actor } from "../actor.js";
import { seatEligible } from "../rules/seat-eligibility.js";

export async function loadSeatCandidates(
  repo: ScopedRepository,
  input: {
    readonly stage: ReviewStageValue;
    readonly projectId: string;
    readonly projectClientId: string | null;
    readonly uploadedBy: string | null;
  },
): Promise<ReviewerCandidate[]> {
  const rows = await repo
    .select({
      userId: workspaceMembers.userId,
      name: users.name,
      role: workspaceMembers.role,
      clientId: workspaceMembers.clientId,
      epoch: workspaceMembers.permissionEpoch,
      grantedProjectId: clientProjectAccess.projectId,
    })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    // At most one row per member: the grant is unique per member and project.
    .leftJoin(
      clientProjectAccess,
      and(eq(clientProjectAccess.memberId, workspaceMembers.id), eq(clientProjectAccess.projectId, input.projectId)),
    )
    .where(isNull(users.deletedAt));

  const { workspaceId } = repo;
  const eligibleRows = rows.flatMap((row) => {
    const { userId, epoch } = row;
    const role = MEMBER_ROLES.find((known) => known === row.role);
    // The actors `loadActor` would build for these rows.
    const actor: Actor | null =
      row.role === "client_reviewer"
        ? row.clientId === null
          ? null
          : { kind: "client", userId, workspaceId, clientId: row.clientId, epoch }
        : role
          ? { kind: "member", userId, workspaceId, role, epoch }
          : null;
    const eligible = seatEligible({
      actor,
      grantedProjectIds: new Set(row.grantedProjectId === null ? [] : [row.grantedProjectId]),
      stage: input.stage,
      projectId: input.projectId,
      projectClientId: input.projectClientId,
      uploadedBy: input.uploadedBy,
    });
    return eligible
      ? [{ userId, name: row.name, role: row.role, kind: actor!.kind === "client" ? ("client" as const) : ("team" as const) }]
      : [];
  });
  // Sorted here, so the order does not depend on the database's collation (capitals first under "C").
  return eligibleRows.sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
}
