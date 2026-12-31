import type { AppAuth } from "@repo/auth";
import {
  and,
  auditLogs,
  clients,
  editorLedgerEntries,
  eq,
  generateId,
  clientProjectAccess,
  inArray,
  keyset,
  projectMemberAssignments,
  projects,
  reviewRequests,
  tasks,
  workflowStatuses,
  workspaceMembers,
  type Database,
  countWhere,
  count,
  deliverables,
  not,
  or,
  isNull,
} from "@repo/db";
import { actorUserId, authorize, loadPolicyContext, toPerm, visibleProjectIds, visibleTaskCondition } from "@repo/authz";
import { createProjectSchema, pageQuerySchema, updateProjectSchema } from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { toProjectWire } from "../lib/media-wire.js";
import { AccessChanges, currentEpoch } from "../commands/access-changes.js";
import { withdrawOnMove } from "../commands/canvas.js";
import { assertPlaceFor, lockRoots } from "../commands/containers.js";
import { bumpPermissionEpochs, lockMemberRows } from "../commands/member-locks.js";
import { lockLinksOf } from "../commands/share-links.js";
import { reviewSeats } from "../commands/reviews.js";
import { deletion } from "../commands/support.js";
import { ApiHttpError, isLedgerForeignKeyViolation, ledgerEntriesExist } from "../lib/errors.js";
import { getClientIp, getUserAgent } from "../middleware/auth-tenant.js";
import { requireRequestAuthz } from "../middleware/authz.js";
import { ensureWorkspaceWorkflowStatuses } from "../services/workflow-service.js";

const reviewHistory = () =>
  new ApiHttpError(409, "PROJECT_HAS_REVIEW_HISTORY", "This project has review history, so it cannot be deleted. Archive it instead.");

export interface ProjectRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  redis?: Redis;
}


export function createProjectRoutes(deps: ProjectRoutesDeps): FastifyPluginAsyncZod {
  return async (app) => {
    app.get("/api/v1/workspace/projects", { schema: { querystring: pageQuerySchema } }, async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      const { repo } = authz;
      const workspaceId = repo.workspaceId;
      const userId = actorUserId(authz.actor)!;
      const workspaceRef = { kind: "workspace", id: workspaceId } as const;
      const policy = await authz.authorize(workspaceRef, "view_studio");
      const visible = visibleProjectIds(policy);
      const keys = keyset({ list: "projects", sortBy: projects.updatedAt, id: projects.id, direction: "desc", ...request.query });

      const rows = await repo
        .select({
          id: projects.id,
          workspaceId: projects.workspaceId,
          clientId: projects.clientId,
          clientName: clients.name,
          clientCompany: clients.company,
          name: projects.name,
          description: projects.description,
          status: projects.status,
          dueAt: projects.dueAt,
          createdById: projects.createdById,
          createdAt: projects.createdAt,
          updatedAt: projects.updatedAt,
          cursorKey: keys.key,
        })
        .from(projects)
        .leftJoin(
          clients,
          and(eq(projects.clientId, clients.id), eq(clients.workspaceId, workspaceId)),
        )
        .where(
          and(
            eq(projects.workspaceId, workspaceId),
            isNull(projects.deletedAt),
            visible === null ? undefined : inArray(projects.id, visible),
            keys.after,
          ),
        )
        .orderBy(...keys.orderBy)
        .limit(keys.fetch);
      const { items, nextCursor } = keys.page(rows, (row) => row.id);
      const pageIds = items.map((row) => row.id);

      const countsRows = await repo
        .select({
          projectId: tasks.projectId,
          totalCount: count(),
          openCount: countWhere(
            not(inArray(workflowStatuses.systemCategory, ["approved", "delivered", "archived"])),
          ),
        })
        .from(tasks)
        .innerJoin(workflowStatuses, eq(tasks.statusId, workflowStatuses.id))
        // Someone assigned only a task counts only what they can open.
        .where(and(eq(tasks.workspaceId, workspaceId), inArray(tasks.projectId, pageIds), visibleTaskCondition(policy)))
        .groupBy(tasks.projectId);

      const countsMap = new Map(
        countsRows.map((row) => [
          row.projectId,
          { totalTasks: row.totalCount, openTasks: row.openCount },
        ]),
      );

      const assignmentRows = await repo
        .select({
          projectId: projectMemberAssignments.projectId,
        })
        .from(projectMemberAssignments)
        .innerJoin(
          workspaceMembers,
          eq(projectMemberAssignments.memberId, workspaceMembers.id),
        )
        .where(
          and(
            eq(projectMemberAssignments.workspaceId, workspaceId),
            inArray(projectMemberAssignments.projectId, pageIds),
            eq(workspaceMembers.userId, userId),
          ),
        );

      const taskAssignedRows = await repo
        .selectDistinct({ projectId: tasks.projectId })
        .from(tasks)
        .where(and(eq(tasks.workspaceId, workspaceId), inArray(tasks.projectId, pageIds), eq(tasks.assigneeId, userId)));

      const assignedProjectIds = new Set<string>([
        ...assignmentRows.map((a) => a.projectId),
        ...taskAssignedRows.map((t) => t.projectId),
      ]);
      const perms = await authz.load({ projectIds: pageIds });

      return {
        projects: items
          .filter((row) => authorize(perms, { kind: "project", id: row.id }, "view").allow)
          .map((row) => ({
            ...row,
            totalTasks: countsMap.get(row.id)?.totalTasks ?? 0,
            openTasks: countsMap.get(row.id)?.openTasks ?? 0,
            isAssignedToMe: assignedProjectIds.has(row.id),
            _perm: toPerm(authz.allowedActions(perms, { kind: "project", id: row.id })),
          })),
        nextCursor,
        _perm: toPerm(authz.allowedActions(policy, workspaceRef)),
      };
    });

    app.get(
      "/api/v1/workspace/projects/:projectId",
      {
        schema: {
          params: z.object({ projectId: z.string().min(1) }),
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const workspaceId = repo.workspaceId;
        const ref = { kind: "project", id: request.params.projectId } as const;
        const policy = await authz.authorize(ref, "view");
        const workspaceRef = { kind: "workspace", id: workspaceId } as const;
        // The staff row: a client granted the project has the portal instead.
        authz.assert(policy, workspaceRef, "view_studio");

        const [project] = await repo
          .select({
            id: projects.id,
            workspaceId: projects.workspaceId,
            clientId: projects.clientId,
            clientName: clients.name,
            clientCompany: clients.company,
            name: projects.name,
            description: projects.description,
            status: projects.status,
            dueAt: projects.dueAt,
            createdById: projects.createdById,
            createdAt: projects.createdAt,
            updatedAt: projects.updatedAt,
          })
          .from(projects)
          .leftJoin(
            clients,
            and(
              eq(projects.clientId, clients.id),
              eq(clients.workspaceId, workspaceId),
            ),
          )
          .where(
            and(
              eq(projects.id, request.params.projectId),
              eq(projects.workspaceId, workspaceId),
            ),
          )
          .limit(1);

        if (!project) {
          throw new ApiHttpError(404, "PROJECT_NOT_FOUND", "Project not found.");
        }

        const statuses = await ensureWorkspaceWorkflowStatuses(repo);

        return {
          project: { ...project, _perm: toPerm(authz.allowedActions(policy, ref)) },
          statuses,
          _perm: toPerm(authz.allowedActions(policy, workspaceRef)),
        };
      },
    );

    app.post(
      "/api/v1/workspace/projects",
      {
        schema: {
          body: createProjectSchema,
        },
      },
      async (request, reply) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const workspaceId = repo.workspaceId;
        const containerId = request.body.containerId ?? null;
        const policy = await authz.load({ containerIds: containerId === null ? [] : [containerId] });
        authz.assert(policy, { kind: "workspace", id: workspaceId }, "manage_projects");
        if (containerId !== null) authz.assert(policy, { kind: "project_container", id: containerId }, "view");

        const grantContacts = request.body.grantClientContacts === true;
        if (grantContacts && !request.body.clientId) {
          throw new ApiHttpError(400, "CLIENT_REQUIRED", "Choose a client to give its contacts access.");
        }

        if (request.body.clientId) {
          const [clientRow] = await repo
            .select({ id: clients.id })
            .from(clients)
            .where(
              and(
                eq(clients.id, request.body.clientId),
                eq(clients.workspaceId, workspaceId),
              ),
            )
            .limit(1);

          if (!clientRow) {
            throw new ApiHttpError(
              404,
              "CLIENT_NOT_FOUND",
              "Client organization not found in this workspace.",
            );
          }
        }

        const now = new Date();
        const projectId = generateId();

        await ensureWorkspaceWorkflowStatuses(repo);

        const clientId = request.body.clientId ?? null;
        const audit = {
          workspaceId: workspaceId,
          actorUserId: actorUserId(authz.actor),
          targetType: "project",
          targetId: projectId,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
        };
        const { created, grantedContacts } = await repo.transaction(async (tx) => {
          // The client's row first: its containers cannot change until the project is in one.
          if (containerId !== null) {
            await lockRoots(tx, [clientId]);
            await assertPlaceFor(tx, containerId, clientId);
          }
          // Lock order (§6.6): the contacts' member rows before the project and its grants,
          // so one removed or moved to another client meanwhile is not given access.
          let contactIds: string[] = [];
          if (grantContacts) {
            const isContact = and(
              eq(workspaceMembers.workspaceId, workspaceId),
              eq(workspaceMembers.role, "client_reviewer"),
              eq(workspaceMembers.clientId, clientId!),
            );
            const found = await tx.select({ id: workspaceMembers.id }).from(workspaceMembers).where(isContact);
            const locked = await lockMemberRows(tx, found.map((row) => row.id));
            contactIds = locked
              .filter((row) => row.role === "client_reviewer" && row.clientId === clientId)
              .map((row) => row.id);
          }

          const [created] = await tx
            .insert(projects)
            .values({
              id: projectId,
              workspaceId: workspaceId,
              clientId,
              containerId,
              name: request.body.name,
              description: request.body.description ?? null,
              status: request.body.status,
              dueAt: request.body.dueAt ? new Date(request.body.dueAt) : null,
              createdById: actorUserId(authz.actor),
              createdAt: now,
              updatedAt: now,
            })
            .returning();

          await tx.insert(auditLogs).values({
            ...audit,
            id: generateId(),
            action: "project.created",
            metadata: { name: request.body.name, clientId, ...(containerId === null ? {} : { containerId }) },
          });

          if (grantContacts) {
            // Asked of the new project itself, which only this transaction can see.
            const policy = await loadPolicyContext(tx, authz.actor, { projectIds: [projectId] });
            authz.assert(policy, { kind: "project", id: projectId }, "manage_access");
          }
          for (const memberId of contactIds) {
            await tx.insert(clientProjectAccess).values({
              id: generateId(),
              workspaceId: workspaceId,
              clientId: clientId!,
              memberId,
              projectId,
            });
            await tx.insert(auditLogs).values({
              ...audit,
              id: generateId(),
              action: "project.client_access_updated",
              metadata: { memberId, granted: true },
            });
          }

          return { created, grantedContacts: contactIds.length };
        });

        return reply.status(201).send({ project: toProjectWire(created!), grantedContacts });
      },
    );

    app.patch(
      "/api/v1/workspace/projects/:projectId",
      {
        schema: {
          params: z.object({ projectId: z.string().min(1) }),
          body: updateProjectSchema,
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const workspaceId = repo.workspaceId;
        const ref = { kind: "project", id: request.params.projectId } as const;
        await authz.authorize(ref, "update");

        const [existing] = await repo
          .select()
          .from(projects)
          .where(
            and(
              eq(projects.id, request.params.projectId),
              eq(projects.workspaceId, workspaceId),
            ),
          )
          .limit(1);

        if (!existing) {
          throw new ApiHttpError(404, "PROJECT_NOT_FOUND", "Project not found.");
        }

        if (request.body.clientId) {
          const [clientRow] = await repo
            .select({ id: clients.id })
            .from(clients)
            .where(
              and(
                eq(clients.id, request.body.clientId),
                eq(clients.workspaceId, workspaceId),
              ),
            )
            .limit(1);
          if (!clientRow) {
            throw new ApiHttpError(
              404,
              "CLIENT_NOT_FOUND",
              "Client organization not found in this workspace.",
            );
          }
        }

        const audit = { actorUserId: actorUserId(authz.actor), ipAddress: getClientIp(request), userAgent: getUserAgent(request) };
        const access = new AccessChanges();
        const updated = await repo.transaction(async (tx) => {
          // A new client is a structural change under both: their rows first, then the member
          // rows of those who lose the project, then the project (§6.6).
          const nextClient = request.body.clientId;
          if (nextClient !== undefined && nextClient !== existing.clientId) {
            await lockRoots(tx, [existing.clientId, nextClient]);
            // A project with no client has no client's users to lose.
            if (existing.clientId !== null) {
              const losing = await tx
                .select({ id: clientProjectAccess.memberId })
                .from(clientProjectAccess)
                .where(and(eq(clientProjectAccess.projectId, existing.id), eq(clientProjectAccess.clientId, existing.clientId)));
              await lockMemberRows(tx, losing.map((row) => row.id));
            }
          }
          // Lock order (§6.6): the project row, held to commit, before any deliverable. The
          // values below start from this locked row, not the earlier read, so a concurrent
          // change is neither written back nor missed when the client is compared.
          const [locked] = await tx
            .select()
            .from(projects)
            .where(and(eq(projects.id, existing.id), eq(projects.workspaceId, workspaceId)))
            .limit(1)
            .for("update");
          if (!locked || locked.deletedAt !== null) {
            throw new ApiHttpError(404, "PROJECT_NOT_FOUND", "Project not found.");
          }
          // Another request changed the client since the read above: the rows held are not that client's.
          if (nextClient !== undefined && locked.clientId !== existing.clientId) {
            throw new ApiHttpError(409, "STALE_RESOURCE", "This project moved to another client meanwhile.");
          }
          const [row] = await tx
            .update(projects)
            .set({
              name: request.body.name ?? locked.name,
              description:
                request.body.description === undefined
                  ? locked.description
                  : request.body.description,
              clientId:
                request.body.clientId === undefined
                  ? locked.clientId
                  : request.body.clientId,
              // A container belongs to one client, so it does not come along.
              containerId: nextClient === undefined || nextClient === locked.clientId ? locked.containerId : null,
              status: request.body.status ?? locked.status,
              dueAt:
                request.body.dueAt === undefined
                  ? locked.dueAt
                  : request.body.dueAt
                    ? new Date(request.body.dueAt)
                    : null,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(projects.id, locked.id),
                eq(projects.workspaceId, workspaceId),
              ),
            )
            .returning();

          await tx.insert(auditLogs).values({
            id: generateId(),
            workspaceId: workspaceId,
            actorUserId: audit.actorUserId,
            action: "project.updated",
            targetType: "project",
            targetId: locked.id,
            ipAddress: audit.ipAddress,
            userAgent: audit.userAgent,
            metadata: {
              status: row?.status ?? locked.status,
              ...(row && row.status !== locked.status ? { before: locked.status, after: row.status } : {}),
            },
          });

          // A project that moves to another client takes its open client-stage seats with it (§5.8).
          if ((row?.clientId ?? null) !== locked.clientId) {
            // Before the seats: the canvas comes ahead of the videos in the lock order.
            await withdrawOnMove(tx, { actor: authz.actor, audit: { ...audit, actorUserId: actorUserId(authz.actor)! } }, locked.id);
            await reviewSeats.reconcileProject(tx, { projectId: locked.id, audit });
            // The previous client's users keep their grants but no longer see the project.
            const holders = await tx
              .select({ memberId: workspaceMembers.id, userId: workspaceMembers.userId })
              .from(clientProjectAccess)
              .innerJoin(workspaceMembers, eq(workspaceMembers.id, clientProjectAccess.memberId))
              .where(and(eq(clientProjectAccess.projectId, locked.id), eq(clientProjectAccess.clientId, locked.clientId ?? "")));
            for (const holder of holders) {
              await access.record(tx, {
                memberId: holder.memberId,
                userId: holder.userId,
                change: "grant_removed",
                projectIds: [locked.id],
                epoch: await currentEpoch(tx, holder.memberId),
                actorUserId: audit.actorUserId,
              });
            }
          }
          return row;
        });
        await access.publish(deps.redis);

        return { project: updated && toProjectWire(updated) };
      },
    );

    app.delete(
      "/api/v1/workspace/projects/:projectId",
      {
        schema: {
          params: z.object({ projectId: z.string().min(1) }),
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const workspaceId = repo.workspaceId;
        const ref = { kind: "project", id: request.params.projectId } as const;
        await authz.authorize(ref, "delete");

        // The check, the delete and the audit row are one transaction; the lock
        // holds off an approval until the delete is done.
        const deleted = await repo
          .transaction(async (tx) => {
            // Lock order (§6.6): the members holding a grant or assignment here (the delete
            // cascades to those rows), then project, share links, deliverables, tasks.
            const holders = await Promise.all([
              tx.select({ id: clientProjectAccess.memberId }).from(clientProjectAccess).where(eq(clientProjectAccess.projectId, request.params.projectId)),
              tx.select({ id: projectMemberAssignments.memberId }).from(projectMemberAssignments).where(eq(projectMemberAssignments.projectId, request.params.projectId)),
            ]);
            const members = await lockMemberRows(tx, holders.flat().map((row) => row.id));
            const [found] = await tx
              .select({ deletedAt: projects.deletedAt })
              .from(projects)
              .where(eq(projects.id, request.params.projectId))
              .for("update");
            if (!found || found.deletedAt !== null) return undefined;
            await bumpPermissionEpochs(tx, members);
            await lockLinksOf(tx, { projectId: request.params.projectId });
            const work = await tx
              .select({ status: deliverables.status, deliveredAt: deliverables.deliveredAt })
              .from(deliverables)
              .where(eq(deliverables.projectId, request.params.projectId))
              .orderBy(deliverables.id)
              .for("update");
            // The rule for deleting one of them (§5.6): approved and delivered work is archived.
            if (work.some((row) => row.status === "approved" || row.deliveredAt !== null)) {
              throw new ApiHttpError(
                409,
                "PROJECT_HAS_APPROVED_DELIVERABLES",
                "This project has approved or delivered videos, so it cannot be deleted. Archive it instead.",
              );
            }

            // Ledger rows are permanent (Invariant 14) and every FK to them is NO ACTION.
            // Locking the tasks first holds off a per-task entry until the delete is done;
            // a per-deliverable entry is held off by the deliverable locks above.
            const projectTasks = await tx
              .select({ id: tasks.id })
              .from(tasks)
              .where(eq(tasks.projectId, request.params.projectId))
              .orderBy(tasks.id)
              .for("update");
            const [entry] = await tx
              .select({ id: editorLedgerEntries.id })
              .from(editorLedgerEntries)
              .where(
                or(
                  eq(editorLedgerEntries.projectId, request.params.projectId),
                  inArray(
                    editorLedgerEntries.taskId,
                    projectTasks.map((task) => task.id),
                  ),
                  inArray(
                    editorLedgerEntries.deliverableId,
                    tx
                      .select({ id: deliverables.id })
                      .from(deliverables)
                      .where(eq(deliverables.projectId, request.params.projectId)),
                  ),
                ),
              )
              .limit(1);
            if (entry) throw ledgerEntriesExist("project");

            // Review records are permanent, and a mark trips no foreign key.
            const [request_] = await tx
              .select({ id: reviewRequests.id })
              .from(reviewRequests)
              .where(eq(reviewRequests.projectId, request.params.projectId))
              .limit(1);
            if (request_) throw reviewHistory();

            // Marked, not removed: everything under it is gone with it, and comes back with it.
            const [row] = await tx
              .update(projects)
              .set(deletion({ actorUserId: actorUserId(authz.actor) }))
              .where(and(eq(projects.id, request.params.projectId), eq(projects.workspaceId, workspaceId)))
              .returning({ id: projects.id, name: projects.name, purgeAfter: projects.purgeAfter });
            if (row) {
              await tx.insert(auditLogs).values({
                id: generateId(),
                workspaceId: workspaceId,
                actorUserId: actorUserId(authz.actor),
                action: "project.deleted",
                targetType: "project",
                targetId: row.id,
                ipAddress: getClientIp(request),
                userAgent: getUserAgent(request),
                metadata: { name: row.name, purgeAfter: row.purgeAfter },
              });
            }
            return row;
          })
          .catch((error: unknown) => {
            // The ledger is append-only (Invariant 14), so its rows block the delete.
            if (isLedgerForeignKeyViolation(error)) throw ledgerEntriesExist("project");
            throw error;
          });

        if (!deleted) {
          throw new ApiHttpError(404, "PROJECT_NOT_FOUND", "Project not found.");
        }

        return { deleted: true, projectId: deleted.id };
      },
    );

    app.post(
      "/api/v1/workspace/projects/:projectId/claim",
      {
        schema: {
          params: z.object({ projectId: z.string().min(1) }),
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        await authz.authorize({ kind: "workspace", id: repo.workspaceId }, "claim_project");
        const workspaceId = repo.workspaceId;
        const userId = actorUserId(authz.actor)!;

        const [proj] = await repo
          .select({ id: projects.id })
          .from(projects)
          .where(
            and(
              eq(projects.id, request.params.projectId),
              eq(projects.workspaceId, workspaceId),
              isNull(projects.deletedAt),
            ),
          )
          .limit(1);
        if (!proj) {
          throw new ApiHttpError(404, "PROJECT_NOT_FOUND", "Project not found.");
        }

        const [member] = await repo
          .select({ id: workspaceMembers.id })
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.workspaceId, workspaceId),
              eq(workspaceMembers.userId, userId),
            ),
          )
          .limit(1);
        if (!member) {
          throw new ApiHttpError(403, "FORBIDDEN", "Workspace membership required.");
        }

        const [existing] = await repo
          .select({ id: projectMemberAssignments.id })
          .from(projectMemberAssignments)
          .where(
            and(
              eq(projectMemberAssignments.projectId, proj.id),
              eq(projectMemberAssignments.memberId, member.id),
            ),
          )
          .limit(1);

        if (!existing) {
          await repo.insert(projectMemberAssignments).values({
            id: generateId(),
            workspaceId: workspaceId,
            projectId: proj.id,
            memberId: member.id,
          });
        }

        return { claimed: true, projectId: proj.id };
      },
    );
  };
}
