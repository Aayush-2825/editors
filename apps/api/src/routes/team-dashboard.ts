/**
 * The team's work, for those who run it (DASHBOARDS-CUSTOMISATION-PLAN §5.2):
 * a row a person, one person's tasks and videos, and the same rows as CSV.
 * Names and roles only; read-only, and no way to act as anyone.
 */
import type { AppAuth } from "@repo/auth";
import { actorUserId } from "@repo/authz";
import {
  and,
  auditLogs,
  deliverables,
  deliveryCredit,
  eq,
  generateId,
  inArray,
  InvalidCursorError,
  isNull,
  keyset,
  projects,
  tasks,
  workflowStatuses,
  type Database,
} from "@repo/db";
import { pageQuerySchema } from "@repo/shared";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import { getClientIp, getUserAgent } from "../middleware/auth-tenant.js";
import { teamCsv } from "../lib/team-csv.js";
import {
  hasAlert,
  OPEN_CATEGORIES,
  STUDIO_ROLES,
  summaryOf,
  teamNumbers,
  wirePerson,
  type PersonNumbers,
} from "../lib/team-numbers.js";
import { requireRequestAuthz } from "../middleware/authz.js";

export interface TeamDashboardRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

const TEAM_CSV_ROWS = 5000;
const PATH = "/api/v1/workspace/team-dashboard";

const sortValues = {
  name: (p: PersonNumbers) => p.name.toLowerCase(),
  role: (p: PersonNumbers) => p.role,
  inProgress: (p: PersonNumbers) => p.inProgress,
  inReview: (p: PersonNumbers) => p.inReview,
  overdue: (p: PersonNumbers) => p.overdue,
  dueSoon: (p: PersonNumbers) => p.dueSoon,
  delivered: (p: PersonNumbers) => p.deliveredThisWeek,
  workload: (p: PersonNumbers) => p.workload,
  lastActivity: (p: PersonNumbers) => p.lastActivityAt?.getTime() ?? 0,
};
type Sort = keyof typeof sortValues;

const filterQuery = z.object({
  role: z.enum(STUDIO_ROLES).optional(),
  projectId: z.string().min(1).optional(),
  clientId: z.string().min(1).optional(),
  alert: z.enum(["overdue", "due_soon", "inactive"]).optional(),
  sort: z.enum(Object.keys(sortValues) as [Sort, ...Sort[]]).default("name"),
  direction: z.enum(["asc", "desc"]).default("asc"),
});
type Filters = z.infer<typeof filterQuery>;

const position = z.object({ s: z.string(), v: z.union([z.string(), z.number()]), id: z.string() });
type Position = z.infer<typeof position>;

/** Rows are computed, so their pages are cut here: a cursor is the last row's sort value and id. */
function pageOfPeople(people: readonly PersonNumbers[], filters: Filters, limit: number, cursor?: string) {
  const value = sortValues[filters.sort];
  const scope = JSON.stringify(["team", filters.sort, filters.direction, filters.role, filters.projectId, filters.clientId, filters.alert]);
  const sign = filters.direction === "asc" ? 1 : -1;
  const compare = (a: Omit<Position, "s">, b: Omit<Position, "s">) =>
    sign * (a.v < b.v ? -1 : a.v > b.v ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const at = (person: PersonNumbers) => ({ v: value(person), id: person.userId });

  let after: Position | null = null;
  if (cursor) {
    try {
      after = position.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
    } catch {
      throw new InvalidCursorError();
    }
    if (after.s !== scope) throw new InvalidCursorError();
  }
  const rest = [...people].sort((a, b) => compare(at(a), at(b))).filter((person) => !after || compare(at(person), after) > 0);
  const rows = rest.slice(0, limit);
  const last = rows.at(-1);
  const nextCursor = rest.length > limit && last ? Buffer.from(JSON.stringify({ s: scope, ...at(last) })).toString("base64url") : null;
  return { rows, nextCursor };
}

export function createTeamDashboardRoutes(deps: TeamDashboardRoutesDeps): FastifyPluginAsyncZod {
  async function manager(request: FastifyRequest) {
    const authz = await requireRequestAuthz(deps, request);
    await authz.authorize({ kind: "workspace", id: authz.repo.workspaceId }, "view_team_workload");
    return authz;
  }

  /** The filtered team: `people` for the rows, `all` for the chips, which an alert filter must not change. */
  async function team(repo: Awaited<ReturnType<typeof manager>>["repo"], filters: Filters) {
    const { people: all, ...rest } = await teamNumbers(repo, {
      ...(filters.role ? { role: filters.role } : {}),
      ...(filters.projectId ? { projectIds: [filters.projectId] } : {}),
      ...(filters.clientId ? { clientId: filters.clientId } : {}),
    });
    return { all, people: filters.alert ? all.filter(hasAlert[filters.alert]) : all, ...rest };
  }

  return async (app) => {
    app.get(PATH, { schema: { querystring: filterQuery.extend(pageQuerySchema.shape) } }, async (request) => {
      const { repo } = await manager(request);
      const { cursor, limit, ...filters } = request.query;
      const { all, people, timeZone, weekStart } = await team(repo, filters);
      const { rows, nextCursor } = pageOfPeople(people, filters, limit, cursor);
      return { people: rows.map(wirePerson), nextCursor, summary: summaryOf(all), timeZone, weekStart: weekStart.toISOString() };
    });

    app.get(`${PATH}/export.csv`, { schema: { querystring: filterQuery } }, async (request, reply) => {
      const authz = await manager(request);
      const { repo } = authz;
      const { people } = await team(repo, request.query);
      const { rows } = pageOfPeople(people, request.query, people.length);
      const csv = teamCsv(rows.map(wirePerson), TEAM_CSV_ROWS);
      await repo.insert(auditLogs).values({
        id: generateId(),
        actorUserId: actorUserId(authz.actor)!,
        action: "team_dashboard.exported",
        targetType: "workspace",
        targetId: repo.workspaceId,
        ipAddress: getClientIp(request),
        userAgent: getUserAgent(request),
        metadata: { ...request.query, people: Math.min(rows.length, TEAM_CSV_ROWS) },
      });
      return reply
        .header("Content-Type", "text/csv; charset=utf-8")
        .header("Content-Disposition", 'attachment; filename="team-dashboard.csv"')
        .send(csv);
    });

    app.get(
      `${PATH}/:userId`,
      {
        schema: {
          params: z.object({ userId: z.string().min(1) }),
          querystring: z.object({
            limit: pageQuerySchema.shape.limit,
            tasksCursor: z.string().optional(),
            deliverablesCursor: z.string().optional(),
          }),
        },
      },
      async (request) => {
        const { repo } = await manager(request);
        const { userId } = request.params;
        const { limit, tasksCursor, deliverablesCursor } = request.query;
        const [person] = (await teamNumbers(repo, { userIds: [userId] })).people;
        if (!person) throw new ApiHttpError(404, "NOT_FOUND", "Not found.");

        const taskKeys = keyset({
          list: "team-tasks",
          filters: { userId },
          sortBy: tasks.createdAt,
          id: tasks.id,
          direction: "desc",
          limit,
          cursor: tasksCursor,
        });
        const taskRows = await repo
          .select({
            id: tasks.id,
            title: tasks.title,
            projectId: tasks.projectId,
            projectName: projects.name,
            status: workflowStatuses.label,
            category: workflowStatuses.systemCategory,
            priority: tasks.priority,
            dueAt: tasks.dueAt,
            cursorKey: taskKeys.key,
          })
          .from(tasks)
          .innerJoin(workflowStatuses, eq(workflowStatuses.id, tasks.statusId))
          .innerJoin(projects, eq(projects.id, tasks.projectId))
          .where(
            and(
              eq(tasks.assigneeId, userId),
              inArray(workflowStatuses.systemCategory, [...OPEN_CATEGORIES]),
              isNull(projects.deletedAt),
              taskKeys.after,
            ),
          )
          .orderBy(...taskKeys.orderBy)
          .limit(taskKeys.fetch);

        const deliverableKeys = keyset({
          list: "team-deliverables",
          filters: { userId },
          sortBy: deliverables.createdAt,
          id: deliverables.id,
          direction: "desc",
          limit,
          cursor: deliverablesCursor,
        });
        const deliverableRows = await repo
          .select({
            id: deliverables.id,
            name: deliverables.name,
            projectId: deliverables.projectId,
            projectName: projects.name,
            status: deliverables.status,
            deliveredAt: deliverables.deliveredAt,
            cursorKey: deliverableKeys.key,
          })
          .from(deliverables)
          .leftJoin(tasks, eq(tasks.id, deliverables.taskId))
          .innerJoin(projects, eq(projects.id, deliverables.projectId))
          .where(and(eq(deliveryCredit, userId), isNull(deliverables.deletedAt), isNull(projects.deletedAt), deliverableKeys.after))
          .orderBy(...deliverableKeys.orderBy)
          .limit(deliverableKeys.fetch);

        const taskPage = taskKeys.page(taskRows, (row) => row.id);
        const deliverablePage = deliverableKeys.page(deliverableRows, (row) => row.id);
        return {
          person: wirePerson(person),
          tasks: taskPage.items,
          tasksNextCursor: taskPage.nextCursor,
          deliverables: deliverablePage.items,
          deliverablesNextCursor: deliverablePage.nextCursor,
        };
      },
    );
  };
}
