/**
 * Home (DASHBOARDS-CUSTOMISATION-PLAN §5.2, §5.3): the sections of the caller's
 * role, each with its data. A widget never shows more than its reader may load:
 * one whose action they lack is left out. "Needs review" is not counted here; the
 * web reads the review queue for it.
 */
import type { AppAuth } from "@repo/auth";
import { actorUserId, authorize, type Action } from "@repo/authz";
import {
  and,
  asc,
  deliverables,
  eq,
  gte,
  inArray,
  inLiveProject,
  isNull,
  lt,
  projects,
  tasks,
  versions,
  workflowStatuses,
  workspaces,
  type Database,
} from "@repo/db";
import { dayIn, storageHardStopBytes, type HomeWidgetType, type TenantRole } from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { DomainConfig } from "../lib/domain.js";
import { editorBalances } from "../lib/editor-balances.js";
import { hasAlert, OPEN_CATEGORIES, summaryOf, teamNumbers, wirePerson, workspaceZone } from "../lib/team-numbers.js";
import { requireRequestAuthz } from "../middleware/authz.js";

export interface HomeRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

type Placed = readonly [HomeWidgetType, "half" | "full"];

const MANAGER: readonly Placed[] = [
  ["needs_attention", "full"],
  ["kpi_summary", "full"],
  ["team_table", "full"],
  ["upload_cadence", "half"],
];
const MAKER: readonly Placed[] = [
  ["clips_needing_revision", "full"],
  ["due_this_week", "half"],
  ["my_tasks", "full"],
];
const LAYOUTS: Partial<Record<TenantRole, readonly Placed[]>> = {
  agency_owner: [...MANAGER, ["storage_meter", "half"]],
  project_manager: MANAGER,
  editor: [...MAKER, ["upload_cadence", "half"], ["my_earnings", "half"]],
  scriptwriter: MAKER,
};

/** What a reader must be allowed for a widget to be theirs; every Home needs `view_studio`. */
const WIDGET_ACTION: Partial<Record<HomeWidgetType, Action>> = {
  needs_attention: "view_team_workload",
  kpi_summary: "view_team_workload",
  team_table: "view_team_workload",
  storage_meter: "view_billing",
  my_earnings: "view_payouts",
};

const ROWS = 10;
const CADENCE_DAYS = 14;
const DAY_MS = 86_400_000;

export function createHomeRoutes(deps: HomeRoutesDeps): FastifyPluginAsyncZod {
  return async (app) => {
    app.get("/api/v1/workspace/home", async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      const { repo } = authz;
      const ref = { kind: "workspace", id: repo.workspaceId } as const;
      const policy = await authz.authorize(ref, "view_studio");
      const userId = actorUserId(authz.actor)!;
      const may = (action: Action) => authorize(policy, ref, action as "view_studio").allow;
      const seesEveryone = may("view_team_workload");
      const layout = (authz.actor.kind === "member" ? (LAYOUTS[authz.actor.role] ?? []) : []).filter(
        ([type]) => !WIDGET_ACTION[type] || may(WIDGET_ACTION[type]),
      );

      const now = new Date();
      let team: ReturnType<typeof teamNumbers> | undefined;
      const everyone = () => (team ??= teamNumbers(repo, seesEveryone ? {} : { userIds: [userId] }, now));

      const myTasks = async (dueBefore?: Date, category?: "changes_requested") =>
        repo
          .select({
            taskId: tasks.id,
            title: tasks.title,
            projectId: tasks.projectId,
            projectName: projects.name,
            dueAt: tasks.dueAt,
          })
          .from(tasks)
          .innerJoin(workflowStatuses, eq(workflowStatuses.id, tasks.statusId))
          .innerJoin(projects, eq(projects.id, tasks.projectId))
          .where(
            and(
              eq(tasks.assigneeId, userId),
              inArray(workflowStatuses.systemCategory, category ? [category] : [...OPEN_CATEGORIES]),
              isNull(projects.deletedAt),
              dueBefore ? lt(tasks.dueAt, dueBefore) : undefined,
            ),
          )
          .orderBy(asc(tasks.dueAt), asc(tasks.id))
          .limit(ROWS);

      const load: Partial<Record<HomeWidgetType, () => Promise<unknown>>> = {
        needs_attention: async () => {
          const { people } = await everyone();
          return {
            overdue: people.filter(hasAlert.overdue).slice(0, ROWS).map(wirePerson),
            inactive: people.filter(hasAlert.inactive).slice(0, ROWS).map(wirePerson),
          };
        },
        kpi_summary: async () => summaryOf((await everyone()).people),
        team_table: async () => {
          const { people } = await everyone();
          const byName = [...people].sort((a, b) => a.name.localeCompare(b.name));
          return { people: byName.slice(0, ROWS).map(wirePerson), total: people.length };
        },
        my_tasks: async () => {
          const me = (await everyone()).people.find((person) => person.userId === userId)!;
          return { ...wirePerson(me), tasks: await myTasks() };
        },
        clips_needing_revision: async () => ({ tasks: await myTasks(undefined, "changes_requested") }),
        // Before next Monday in the workspace's zone, so what is already late is here too.
        due_this_week: async () => ({ tasks: await myTasks(new Date((await everyone()).weekStart.getTime() + 7 * DAY_MS)) }),
        upload_cadence: async () => {
          const zone = await workspaceZone(repo);
          const since = new Date(now.getTime() - (CADENCE_DAYS - 1) * DAY_MS);
          const uploads = await repo
            .select({ at: versions.createdAt })
            .from(versions)
            .innerJoin(deliverables, eq(deliverables.id, versions.deliverableId))
            .where(
              and(
                isNull(versions.deletedAt),
                isNull(deliverables.deletedAt),
                inLiveProject(deliverables.projectId),
                gte(versions.createdAt, new Date(since.getTime() - DAY_MS)),
                seesEveryone ? undefined : eq(versions.uploadedBy, userId),
              ),
            );
          const days = new Map(Array.from({ length: CADENCE_DAYS }, (_, i) => [dayIn(new Date(since.getTime() + i * DAY_MS), zone), 0]));
          for (const { at } of uploads) {
            const day = dayIn(at, zone);
            if (days.has(day)) days.set(day, days.get(day)! + 1);
          }
          return { days: [...days].map(([date, count]) => ({ date, count })) };
        },
        my_earnings: async () => {
          const balance = (await editorBalances(repo, [userId]))(userId);
          return {
            owedNowCents: balance.owedNowCents,
            approvedThisMonthCents: balance.approvedThisMonthCents,
            totalEarnedCents: balance.totalEarnedCents,
          };
        },
        storage_meter: async () => {
          const [workspace] = await repo
            .select({ planConfig: workspaces.planConfig })
            .from(workspaces)
            .where(eq(workspaces.id, repo.workspaceId))
            .limit(1);
          return {
            usedBytes: (await repo.storageUsage()).billedBytes,
            quotaBytes: workspace!.planConfig.storageQuotaBytes,
            burstBytes: storageHardStopBytes(workspace!.planConfig),
          };
        },
      };

      // Earnings are a section only where the workspace pays through the app.
      let shown = layout;
      if (shown.some(([type]) => type === "my_earnings")) {
        const [workspace] = await repo
          .select({ payoutsEnabled: workspaces.payoutsEnabled })
          .from(workspaces)
          .where(eq(workspaces.id, repo.workspaceId))
          .limit(1);
        if (!workspace?.payoutsEnabled) shown = shown.filter(([type]) => type !== "my_earnings");
      }

      const widgets = [];
      for (const [type, size] of shown) widgets.push({ type, size, data: await load[type]!() });
      return { widgets };
    });
  };
}
