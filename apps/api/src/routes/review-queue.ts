/**
 * The review queue (B3 plan §5.4): one row per deliverable, its current version,
 * ordered by when it is due. Visibility is in the query, so pages are full and
 * the counts and facets name nothing hidden; `authorize` still decides each row
 * returned, and posters are signed only after it. Reads only: no locks.
 */
import type { AppAuth } from "@repo/auth";
import { actorUserId, authorize, isManager, visibleDeliverableCondition } from "@repo/authz";
import {
  and,
  asc,
  clients,
  countWhere,
  deliverables,
  eq,
  inArray,
  isNotNull,
  isNull,
  keyset,
  not,
  or,
  projects,
  reviewDueAt,
  reviewRequestReviewers,
  reviewRequests,
  tasks,
  users,
  versions,
  type Database,
} from "@repo/db";
import {
  REVIEW_QUEUE_VIEWS,
  reviewQueueQuerySchema,
  type ReviewQueueResponse,
  type ReviewQueueView,
} from "@repo/shared";
import { getQuantizedPresignTtl, type StorageClient } from "@repo/storage";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { derivedKeyOrNull } from "../lib/derived-keys.js";
import type { DomainConfig } from "../lib/domain.js";
import { requireRequestAuthz } from "../middleware/authz.js";

export interface ReviewQueueRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  storage?: StorageClient;
}

/** The request status that put a version into this view; its closing time is when the wait began. */
const CLOSED_AS = { revisions: "changes_requested", ready_for_client: "approved" } as const;

export function createReviewQueueRoutes(deps: ReviewQueueRoutesDeps): FastifyPluginAsyncZod {
  return async (app) => {
    app.get(
      "/api/v1/workspace/review-queue",
      { schema: { querystring: reviewQueueQuerySchema } },
      async (request): Promise<ReviewQueueResponse> => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo, actor } = authz;
        const scope = await authz.authorize({ kind: "workspace", id: repo.workspaceId }, "view_studio");
        const me = actorUserId(actor)!;
        const manager = isManager(actor);
        const { view, cursor, limit, clientId, reviewer } = request.query;
        const assigneeId = request.query.assigneeId === "me" ? me : request.query.assigneeId;

        const listable = and(
          isNull(deliverables.deletedAt),
          eq(deliverables.isArchived, false),
          // An archived project leaves every view, count and facet.
          not(eq(projects.status, "archived")),
          isNull(versions.deletedAt),
          not(eq(versions.processingStatus, "trashed")),
          visibleDeliverableCondition(scope),
        );
        const narrowed = and(
          assigneeId === undefined
            ? undefined
            : assigneeId === "none"
              ? isNull(tasks.assigneeId)
              : eq(tasks.assigneeId, assigneeId),
          // Intentional: `clientId` filters the rows of any staff member in the projects they
          // can see; only the clients facet is manager-only.
          clientId === undefined ? undefined : eq(projects.clientId, clientId),
          reviewer === undefined
            ? undefined
            : inArray(
                reviewRequests.id,
                repo
                  .select({ id: reviewRequestReviewers.requestId })
                  .from(reviewRequestReviewers)
                  .where(and(eq(reviewRequestReviewers.userId, me), eq(reviewRequestReviewers.state, "pending"))),
              ),
        );

        // No open request is tested on the join column: only then does Postgres plan
        // an anti-join and estimate it (on `id` it expected one row of thousands).
        const closedIn = (status: "changes_requested" | "internal_approved" | "approved") =>
          and(isNull(reviewRequests.versionId), eq(versions.reviewStatus, status))!;
        const inView: Record<ReviewQueueView, ReturnType<typeof closedIn>> = {
          needs_review: isNotNull(reviewRequests.id),
          revisions: closedIn("changes_requested"),
          // What waits to be sent to the client is the managers' list.
          ready_for_client: manager ? closedIn("internal_approved") : inArray(deliverables.id, []),
          approved: and(closedIn("approved"), isNull(deliverables.deliveredAt))!,
          delivered: and(closedIn("approved"), isNotNull(deliverables.deliveredAt))!,
        };

        const keys = keyset({
          list: "review-queue",
          filters: { view, assigneeId, clientId, reviewer: reviewer && me },
          sortBy: reviewDueAt,
          id: deliverables.id,
          direction: "asc",
          limit,
          cursor,
        });
        // Deliverables with their current version, task and open request.
        const onCurrent = eq(versions.id, deliverables.currentVersionId);
        const onOpen = and(eq(reviewRequests.versionId, versions.id), eq(reviewRequests.status, "open"));
        const rows = await repo
          .select({
          deliverableId: deliverables.id,
          name: deliverables.name,
          projectId: projects.id,
          projectName: projects.name,
          clientId: clients.id,
          clientName: clients.name,
          versionId: versions.id,
          versionNumber: versions.versionNumber,
          durationFrames: versions.durationFrames,
          fpsNum: versions.fpsNum,
          fpsDen: versions.fpsDen,
          posterKey: versions.posterKey,
          status: versions.reviewStatus,
          requestStage: reviewRequests.stage,
          requestedAt: reviewRequests.createdAt,
          requestDueAt: reviewRequests.dueAt,
          taskDueAt: tasks.dueAt,
          assigneeId: users.id,
          assigneeName: users.name,
          cursorKey: keys.key,
          })
          .from(deliverables)
          .innerJoin(versions, onCurrent)
          .innerJoin(projects, eq(projects.id, deliverables.projectId))
          .leftJoin(tasks, eq(tasks.id, deliverables.taskId))
          .leftJoin(reviewRequests, onOpen)
          .leftJoin(clients, eq(clients.id, projects.clientId))
          .leftJoin(users, eq(users.id, tasks.assigneeId))
          .where(and(listable, narrowed, inView[view], keys.after))
          .orderBy(...keys.orderBy)
          .limit(keys.fetch);
        const { items, nextCursor } = keys.page(rows, (row) => row.deliverableId);

        const policy = await authz.load({
          deliverableIds: items.map((row) => row.deliverableId),
          versionIds: items.map((row) => row.versionId),
        });
        const visible = items.filter(
          (row) =>
            authorize(policy, { kind: "deliverable", id: row.deliverableId }, "view").allow &&
            authorize(policy, { kind: "version", id: row.versionId }, "view").allow,
        );

        const closedAt = new Map<string, Date>();
        if (view === "revisions" || view === "ready_for_client") {
          const closed = await repo
            .select({ versionId: reviewRequests.versionId, closedAt: reviewRequests.closedAt })
            .from(reviewRequests)
            .where(
              and(
                inArray(reviewRequests.versionId, visible.map((row) => row.versionId)),
                eq(reviewRequests.status, CLOSED_AS[view]),
              ),
            )
            .orderBy(asc(reviewRequests.closedAt));
          // Oldest first, so the latest one stands.
          for (const row of closed) if (row.versionId && row.closedAt) closedAt.set(row.versionId, row.closedAt);
        }

        // Sign only after `authorize`: a URL is access (§9.4).
        const posterUrls = new Map<string, string>();
        const { storage } = deps;
        if (storage) {
          const ttl = getQuantizedPresignTtl();
          await Promise.all(
            visible.map(async (row) => {
              const key = derivedKeyOrNull(row.posterKey, repo.workspaceId);
              if (key) posterUrls.set(row.versionId, await storage.presignGetObject(key, ttl));
            }),
          );
        }

        // One group per assignee and client, for the counts (filtered) and the
        // facets (not filtered, so another one can always be picked).
        const counted = (name: ReviewQueueView) => countWhere(and(narrowed, inView[name])!);
        const groups = await repo
          .select({
            assigneeId: users.id,
            assigneeName: users.name,
            clientId: clients.id,
            clientName: clients.name,
            listed: countWhere(or(...REVIEW_QUEUE_VIEWS.map((name) => inView[name]))!),
            needs_review: counted("needs_review"),
            revisions: counted("revisions"),
            ready_for_client: counted("ready_for_client"),
            approved: counted("approved"),
            delivered: counted("delivered"),
          })
          .from(deliverables)
          .innerJoin(versions, onCurrent)
          .innerJoin(projects, eq(projects.id, deliverables.projectId))
          .leftJoin(tasks, eq(tasks.id, deliverables.taskId))
          .leftJoin(reviewRequests, onOpen)
          .leftJoin(clients, eq(clients.id, projects.clientId))
          .leftJoin(users, eq(users.id, tasks.assigneeId))
          .where(listable)
          .groupBy(users.id, users.name, clients.id, clients.name);

        const counts = { needs_review: 0, revisions: 0, ready_for_client: 0, approved: 0, delivered: 0 };
        const assignees = new Map<string, string>();
        const clientNames = new Map<string, string>();
        for (const group of groups) {
          for (const name of REVIEW_QUEUE_VIEWS) counts[name] += group[name];
          if (group.listed === 0) continue;
          if (group.assigneeId) assignees.set(group.assigneeId, group.assigneeName!);
          if (manager && group.clientId) clientNames.set(group.clientId, group.clientName!);
        }
        const byName = (names: Map<string, string>) =>
          [...names]
            .map(([id, name]) => ({ id, name }))
            .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

        return {
          items: visible.map((row) => {
            const open = row.requestStage !== null;
            const waits = view === "revisions" || view === "ready_for_client";
            const since = open ? row.requestedAt : waits ? closedAt.get(row.versionId) : undefined;
            const dueAt = row.requestDueAt ?? row.taskDueAt;
            return {
              deliverableId: row.deliverableId,
              name: row.name,
              projectId: row.projectId,
              projectName: row.projectName,
              client: row.clientId ? { id: row.clientId, name: row.clientName! } : null,
              version: {
                id: row.versionId,
                versionNumber: row.versionNumber,
                durationFrames: row.durationFrames,
                fpsNum: row.fpsNum,
                fpsDen: row.fpsDen,
                posterUrl: posterUrls.get(row.versionId) ?? null,
              },
              status: row.status,
              // Intentional: a version waiting to be sent to the client (ready_for_client) waits on
              // the team, so "team" there is right.
              waitingOn: open ? (row.requestStage === "client" ? "client" : "team") : waits ? "team" : null,
              waitingSince: since?.toISOString() ?? null,
              dueAt: dueAt?.toISOString() ?? null,
              assignee: row.assigneeId ? { id: row.assigneeId, name: row.assigneeName! } : null,
            };
          }),
          nextCursor,
          counts,
          facets: { assignees: byName(assignees), clients: byName(clientNames) },
        };
      },
    );
  };
}
