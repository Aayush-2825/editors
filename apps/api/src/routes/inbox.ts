/**
 * The Inbox (ARCHITECTURE F10). Everyone has their own; `needs_review` is read
 * live from the open requests, the other tabs from the notifications. What an
 * item is about is checked again whenever it is shown: a person who may no
 * longer see it is told nothing of it.
 */
import type { AppAuth } from "@repo/auth";
import { actorUserId, authorize, toPerm, type PolicyContext, type PolicyRefs, type ResourceRef, visibleRequestCondition } from "@repo/authz";
import {
  and,
  channels,
  count,
  countWhere,
  deliverables,
  eq,
  filterAccessibleChatChannels,
  inArray,
  isNull,
  keyset,
  not,
  notifications,
  projects,
  reviewRequestReviewers,
  reviewRequests,
  users,
  versions,
  workspaceMembers,
  type Database,
  type ScopedRepository, inLiveProject
} from "@repo/db";
import {
  INBOX_TAB_TYPES,
  inboxQuerySchema,
  readInboxItemSchema,
  type InboxCountResponse,
  type InboxNotificationItem,
  type InboxNotificationTab,
  type InboxResponse,
  type InboxReviewItem,
  type InboxTargetType,
} from "@repo/shared";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { changeInboxItem, type InboxChange } from "../commands/inbox.js";
import type { DomainConfig } from "../lib/domain.js";
import { requireRequestAuthz, type RequestAuthz } from "../middleware/authz.js";

export interface InboxRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

type Page = { cursor?: string | undefined; limit: number };
type Row = typeof notifications.$inferSelect;
type Target = Extract<InboxTargetType, ResourceRef["kind"]>;

/** Targets the policy decides itself, and where their ids go. */
const TARGET_REFS = {
  review_request: "requestIds",
  version: "versionIds",
  comment: "commentIds",
  task: "taskIds",
  project: "projectIds",
} as const satisfies Partial<Record<Target, keyof PolicyRefs>>;
const isPolicyTarget = (type: string | null): type is keyof typeof TARGET_REFS => type !== null && type in TARGET_REFS;

/** Open requests on a live video they may see where this person's own answer is missing: the list and its count. */
const waitingFor = (userId: string, scope: PolicyContext) =>
  and(
    visibleRequestCondition(scope),
    eq(reviewRequestReviewers.userId, userId),
    eq(reviewRequestReviewers.state, "pending"),
    eq(reviewRequests.status, "open"),
    isNull(versions.deletedAt),
    isNull(deliverables.deletedAt),
    eq(deliverables.isArchived, false),
    not(eq(projects.status, "archived")),
  );

/** A deleted project's notices are out of the list and its counts until it is restored. */
const unarchived = (userId: string) =>
  and(
    eq(notifications.userId, userId),
    isNull(notifications.archivedAt),
    isNull(notifications.groupedIntoId),
    inLiveProject(notifications.projectId),
  );

/** The names of the people here, by user id. */
async function namesOf(repo: ScopedRepository, userIds: readonly string[]): Promise<Map<string, string>> {
  const rows = await repo
    .select({ id: users.id, name: users.name })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(inArray(workspaceMembers.userId, [...new Set(userIds)]));
  return new Map(rows.map((row) => [row.id, row.name]));
}

const actorIdOf = ({ actor }: Row): string[] =>
  (actor?.kind === "member" || actor?.kind === "client") && typeof actor.id === "string" ? [actor.id] : [];

export function createInboxRoutes(deps: InboxRoutesDeps): FastifyPluginAsyncZod {
  const own = async (request: FastifyRequest) => {
    const authz = await requireRequestAuthz(deps, request);
    const scope = await authz.authorize({ kind: "workspace", id: authz.repo.workspaceId }, "manage_notifications");
    return { authz, scope, userId: actorUserId(authz.actor)! };
  };

  async function reviews(authz: RequestAuthz, scope: PolicyContext, userId: string, page: Page): Promise<InboxResponse> {
    const { repo, actor } = authz;
    const keys = keyset({ list: "inbox-reviews", sortBy: reviewRequests.createdAt, id: reviewRequests.id, direction: "desc", ...page });
    const rows = await repo
      .select({
        id: reviewRequests.id,
        createdAt: reviewRequests.createdAt,
        dueAt: reviewRequests.dueAt,
        requestedBy: reviewRequests.requestedBy,
        versionId: versions.id,
        versionNumber: versions.versionNumber,
        name: deliverables.name,
        projectId: projects.id,
        projectName: projects.name,
        cursorKey: keys.key,
      })
      .from(reviewRequestReviewers)
      .innerJoin(reviewRequests, eq(reviewRequests.id, reviewRequestReviewers.requestId))
      .innerJoin(versions, eq(versions.id, reviewRequests.versionId))
      .innerJoin(deliverables, eq(deliverables.id, versions.deliverableId))
      .innerJoin(projects, eq(projects.id, deliverables.projectId))
      .where(and(waitingFor(userId, scope), keys.after))
      .orderBy(...keys.orderBy)
      .limit(keys.fetch);
    const { items, nextCursor } = keys.page(rows, (row) => row.id);
    const [policy, names] = await Promise.all([
      authz.load({ requestIds: items.map((row) => row.id), versionIds: items.map((row) => row.versionId) }),
      namesOf(repo, items.map((row) => row.requestedBy)),
    ]);
    const visible = items.filter(({ id }) => authorize(policy, { kind: "review_request", id }, "view").allow);
    return {
      items: visible.map((row): InboxReviewItem => {
        const requester = names.get(row.requestedBy);
        const video = encodeURIComponent(row.versionId);
        return {
          kind: "review",
          id: row.id,
          title: `${row.name} v${row.versionNumber}`,
          actor: requester === undefined ? null : { name: requester },
          project: { id: row.projectId, name: row.projectName },
          linkUrl: actor.kind === "client" ? `/portal/videos/${video}` : `/projects/${encodeURIComponent(row.projectId)}/videos/${video}`,
          dueAt: row.dueAt?.toISOString() ?? null,
          createdAt: row.createdAt.toISOString(),
          _perm: toPerm(authz.allowedActions(policy, { kind: "version", id: row.versionId })),
        };
      }),
      nextCursor,
    };
  }

  /** Whether each item may still be opened, in a fixed number of queries. */
  async function opener(authz: RequestAuthz, rows: readonly Row[]): Promise<{ policy: PolicyContext; opens: (row: Row) => boolean }> {
    const { repo, actor } = authz;
    const idsOf = (type: InboxTargetType) => rows.flatMap((row) => (row.targetType === type && row.targetId !== null ? [row.targetId] : []));
    const refs = Object.fromEntries((Object.keys(TARGET_REFS) as (keyof typeof TARGET_REFS)[]).map((type) => [TARGET_REFS[type], idsOf(type)]));
    // An access request is about its project.
    const asked = rows.flatMap((row) => (row.targetType === "project_access_request" && row.projectId !== null ? [row.projectId] : []));
    const policy = await authz.load({ ...refs, projectIds: [...idsOf("project"), ...asked] });
    const rooms = await repo.select().from(channels).where(inArray(channels.id, idsOf("channel")));
    const role = actor.kind === "member" ? actor.role : null;
    const open = new Set((await filterAccessibleChatChannels(repo, { userId: actorUserId(actor)!, role }, rooms)).map((room) => room.id));
    const may = (ref: ResourceRef, action: "view" | "view_billing" = "view") => authorize(policy, ref, action).allow;
    return {
      policy,
      opens: ({ targetType, targetId, projectId }) => {
        // Written before the outbox: it says only what it said when it came.
        if (targetType === null || targetId === null) return true;
        if (isPolicyTarget(targetType)) return may({ kind: targetType, id: targetId });
        if (targetType === "channel") return open.has(targetId);
        // Without a project it names none (a refusal).
        if (targetType === "project_access_request") return projectId === null || may({ kind: "project", id: projectId });
        if (targetType === "workspace") return may({ kind: "workspace", id: repo.workspaceId }, "view_billing");
        return false;
      },
    };
  }

  async function told(authz: RequestAuthz, userId: string, tab: InboxNotificationTab, page: Page): Promise<InboxResponse> {
    const { repo } = authz;
    const keys = keyset({ list: "inbox", filters: { tab }, sortBy: notifications.createdAt, id: notifications.id, direction: "desc", ...page });
    const rows = await repo
      .select({ row: notifications, projectName: projects.name, cursorKey: keys.key })
      .from(notifications)
      .leftJoin(projects, eq(projects.id, notifications.projectId))
      .where(and(unarchived(userId), inArray(notifications.type, [...INBOX_TAB_TYPES[tab]]), keys.after))
      .orderBy(...keys.orderBy)
      .limit(keys.fetch);
    const { items, nextCursor } = keys.page(rows, ({ row }) => row.id);
    const shown = items.map(({ row }) => row);
    const folded = await repo
      .select({ id: notifications.groupedIntoId, size: count() })
      .from(notifications)
      .where(inArray(notifications.groupedIntoId, shown.map((row) => row.id)))
      .groupBy(notifications.groupedIntoId);
    const [{ policy, opens }, names] = await Promise.all([opener(authz, shown), namesOf(repo, shown.flatMap(actorIdOf))]);
    return {
      items: items.map(({ row, projectName }): InboxNotificationItem => {
        const { id, type, targetType, targetId } = row;
        const item = {
          kind: "notification",
          id,
          type,
          groupSize: 1 + (folded.find((group) => group.id === id)?.size ?? 0),
          isRead: row.readAt !== null,
          createdAt: row.createdAt.toISOString(),
        } as const;
        if (!opens(row)) {
          return { ...item, available: false, title: "This item is no longer available", body: null, linkUrl: null, project: null, actor: null, _perm: null };
        }
        const name = names.get(actorIdOf(row)[0] ?? "");
        return {
          ...item,
          available: true,
          title: row.title,
          body: row.body,
          linkUrl: row.linkUrl,
          project: row.projectId !== null && projectName !== null ? { id: row.projectId, name: projectName } : null,
          actor: name === undefined ? null : { name },
          _perm: isPolicyTarget(targetType) && targetId !== null ? toPerm(authz.allowedActions(policy, { kind: targetType, id: targetId })) : null,
        };
      }),
      nextCursor,
    };
  }

  return async (app) => {
    app.get("/api/v1/workspace/inbox", { schema: { querystring: inboxQuerySchema } }, async (request): Promise<InboxResponse> => {
      const { authz, scope, userId } = await own(request);
      const { tab, ...page } = request.query;
      return tab === "needs_review" ? reviews(authz, scope, userId, page) : told(authz, userId, tab, page);
    });

    app.get("/api/v1/workspace/inbox/count", async (request): Promise<InboxCountResponse> => {
      const { authz, scope, userId } = await own(request);
      const { repo } = authz;
      const unread = (tab: InboxNotificationTab) => countWhere(inArray(notifications.type, [...INBOX_TAB_TYPES[tab]]));
      const [told] = await repo
        .select({ mentions: unread("mentions"), assigned: unread("assigned"), updates: unread("updates") })
        .from(notifications)
        .where(and(unarchived(userId), isNull(notifications.readAt)));
      const [waiting] = await repo
        .select({ requests: count() })
        .from(reviewRequestReviewers)
        .innerJoin(reviewRequests, eq(reviewRequests.id, reviewRequestReviewers.requestId))
        .innerJoin(versions, eq(versions.id, reviewRequests.versionId))
        .innerJoin(deliverables, eq(deliverables.id, versions.deliverableId))
        .innerJoin(projects, eq(projects.id, deliverables.projectId))
        .where(waitingFor(userId, scope));
      return { counts: { needs_review: waiting!.requests, ...told! } };
    });

    const params = z.object({ notificationId: z.string().min(1) });
    const change = async (request: FastifyRequest, id: string, what: InboxChange) => {
      const { authz, userId } = await own(request);
      await changeInboxItem(authz.repo, { userId, id, change: what });
      return { ok: true };
    };
    app.post(
      "/api/v1/workspace/inbox/:notificationId/read",
      { schema: { params, body: readInboxItemSchema } },
      (request) => change(request, request.params.notificationId, { read: request.body.read }),
    );
    app.post("/api/v1/workspace/inbox/:notificationId/archive", { schema: { params } }, (request) =>
      change(request, request.params.notificationId, { archive: true }),
    );
  };
}
