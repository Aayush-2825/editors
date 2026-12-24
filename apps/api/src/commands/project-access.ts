/**
 * Project access requests (B2c). Lock order (§6.6): `workspace_members` →
 * `projects` → `project_access_requests` → `project_member_assignments`.
 */
import { deny } from "@repo/authz";
import { appendEvent } from "@repo/commands";
import {
  and,
  auditLogs,
  eq,
  generateId,
  keyset,
  projectAccessRequests,
  projects,
  users,
  workspaceMembers,
  type ScopedRepository,
  isNull
} from "@repo/db";
import { CURRENT_SCHEMA_VERSION, EVENT_CATALOGUE } from "@repo/events";
import {
  MAX_PENDING_PROJECT_ACCESS_REQUESTS,
  type ProjectAccessRequestStatus,
  type ProjectAccessRequestView,
} from "@repo/shared";
import { ApiHttpError } from "../lib/errors.js";
import type { Complete } from "../lib/idempotency.js";
import { AuthzDeniedError } from "../middleware/authz.js";
import { AccessChanges } from "./access-changes.js";
import { setProjectAssignment } from "./assignments.js";
import { assertFresh, versioned, type AuditSource } from "./support.js";

type Row = typeof projectAccessRequests.$inferSelect;

/** The same answer for every project: nothing about it is disclosed. */
export const RECEIVED = { status: "received" } as const;

export async function requestProjectAccess(
  repo: ScopedRepository,
  input: { userId: string; projectId: string; message: string | null; audit: AuditSource; complete: Complete },
): Promise<typeof RECEIVED> {
  return repo.transaction(async (tx) => {
    // Held to commit, so two requests at once cannot both pass the pending cap.
    const [member] = await tx
      .select({ id: workspaceMembers.id, role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(eq(workspaceMembers.userId, input.userId))
      .limit(1)
      .for("no key update");
    if (!member || member.role !== "editor") throw new AuthzDeniedError(deny("role"));

    const id = generateId();
    const type = "project.access_requested";
    await tx.storeProjectAccessRequest({
      id,
      projectId: input.projectId,
      userId: input.userId,
      memberId: member.id,
      message: input.message,
      maxPending: MAX_PENDING_PROJECT_ACCESS_REQUESTS,
      audit: {
        id: generateId(),
        action: type,
        ipAddress: input.audit.ipAddress ?? null,
        userAgent: input.audit.userAgent ?? null,
      },
      event: {
        type,
        schemaVersion: CURRENT_SCHEMA_VERSION,
        aggregateType: EVENT_CATALOGUE[type].aggregateType,
        actor: { kind: "member", id: input.userId },
        payload: EVENT_CATALOGUE[type].payload.parse({ requestId: id, projectId: input.projectId, userId: input.userId }),
      },
    });
    await input.complete(tx, RECEIVED);
    return RECEIVED;
  });
}

type Filter = { status: ProjectAccessRequestStatus; limit: number; cursor?: string } | { id: string };

/** A page of requests with their project and requester, oldest first. */
export async function listProjectAccessRequests(
  repo: ScopedRepository,
  filter: Filter,
): Promise<{ requests: ProjectAccessRequestView[]; nextCursor: string | null }> {
  const keys = keyset({
    list: "access-requests",
    filters: "id" in filter ? { id: filter.id } : { status: filter.status },
    sortBy: projectAccessRequests.createdAt,
    id: projectAccessRequests.id,
    direction: "asc",
    limit: "id" in filter ? 1 : filter.limit,
    cursor: "id" in filter ? undefined : filter.cursor,
  });
  const rows = await repo
    .select({
      request: projectAccessRequests,
      projectName: projects.name,
      userName: users.name,
      role: workspaceMembers.role,
      cursorKey: keys.key,
    })
    .from(projectAccessRequests)
    .innerJoin(projects, eq(projects.id, projectAccessRequests.projectId))
    .innerJoin(users, eq(users.id, projectAccessRequests.userId))
    .leftJoin(workspaceMembers, eq(workspaceMembers.userId, projectAccessRequests.userId))
    .where(
      and(
        isNull(projects.deletedAt),
        "id" in filter
          ? eq(projectAccessRequests.id, filter.id)
          : and(eq(projectAccessRequests.status, filter.status), keys.after),
      ),
    )
    .orderBy(...keys.orderBy)
    .limit(keys.fetch);
  const { items, nextCursor } = keys.page(rows, (row) => row.request.id);
  const requests = items.map(({ request, projectName, userName, role }) => ({
    id: request.id,
    project: { id: request.projectId, name: projectName },
    user: { name: userName, role },
    message: request.message,
    status: request.status,
    rowVersion: request.rowVersion,
    createdAt: request.createdAt.toISOString(),
  }));
  return { requests, nextCursor };
}

export async function decideProjectAccess(
  repo: ScopedRepository,
  input: {
    request: Row;
    decision: "approve" | "decline";
    expectedRowVersion: number;
    audit: AuditSource;
  },
): Promise<ProjectAccessRequestView> {
  const { request, decision, expectedRowVersion, audit } = input;
  const [seen] = (await listProjectAccessRequests(repo, { id: request.id })).requests;
  const notFound = () => new AuthzDeniedError(deny("not_found"));
  if (!seen) throw notFound();
  const view = (row: Row): ProjectAccessRequestView => ({
    ...seen,
    message: row.message,
    status: row.status,
    rowVersion: row.rowVersion,
  });

  const access = new AccessChanges();
  return repo.transaction(async (tx) => {
    const approve = decision === "approve";
    // Approving grants access: the editor, then the project, before the request.
    let member: typeof workspaceMembers.$inferSelect | undefined;
    if (approve) {
      [member] = await tx
        .select()
        .from(workspaceMembers)
        .where(eq(workspaceMembers.userId, request.userId))
        .limit(1)
        .for("update");
      await tx.select({ id: projects.id }).from(projects).where(and(eq(projects.id, request.projectId), isNull(projects.deletedAt))).for("share");
    }
    const [row] = await tx
      .select()
      .from(projectAccessRequests)
      .where(eq(projectAccessRequests.id, request.id))
      .limit(1)
      .for("update");
    if (!row) throw notFound();
    assertFresh("project access request", row, expectedRowVersion, view);
    if (row.status !== "pending") {
      throw new ApiHttpError(409, "INVALID_TRANSITION", "This request has already been decided.");
    }

    if (approve) {
      if (!member || member.role !== "editor") {
        throw new ApiHttpError(409, "MEMBER_CHANGED", "This person is no longer an editor here.");
      }
      await setProjectAssignment(tx, { member, projectId: row.projectId, assigned: true, audit, access });
    }

    const status = approve ? ("approved" as const) : ("declined" as const);
    const updated = await versioned("project access request", view, notFound, () =>
      tx.updateVersioned(projectAccessRequests, {
        id: row.id,
        expectedRowVersion,
        set: { status, decidedBy: audit.actorUserId, decidedAt: new Date(), updatedAt: new Date() },
      }),
    );
    await tx.insert(auditLogs).values({
      id: generateId(),
      workspaceId: tx.workspaceId,
      actorUserId: audit.actorUserId,
      action: `project.access_request_${status}`,
      targetType: "project",
      targetId: row.projectId,
      ipAddress: audit.ipAddress ?? null,
      userAgent: audit.userAgent ?? null,
      metadata: { requestId: row.id, userId: row.userId },
    });
    await appendEvent(tx, {
      type: "project.access_decided",
      aggregate: { id: row.id, seq: updated.eventSeq },
      actor: audit.actorUserId ? { kind: "member", id: audit.actorUserId } : null,
      payload: { requestId: row.id, projectId: row.projectId, userId: row.userId, decision },
    });
    return view(updated);
  });
}
