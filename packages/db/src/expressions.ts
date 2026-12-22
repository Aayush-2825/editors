/**
 * The SQL that apps need beyond the predicate helpers of §5.3, as named
 * expressions, so that the raw `sql` template stays inside this package.
 * Values are always bound as parameters.
 */
import { ilike, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { TEXT_SORT_KEY_LENGTH, type EditedStatus } from "@repo/shared";
import type { NamedSortKey } from "./pagination.js";
import { clients, deliverables, projectFiles, projects, reviewRequests, tasks, versions, workflowStatuses } from "./schema/tables.js";

/**
 * When a deliverable in the review queue is due: its open request's date, else
 * its task's, else the end of time, so that undated rows sort last. The query
 * joins both tables.
 */
export const reviewDueAt: NamedSortKey = {
  name: "review_due",
  expression: sql`coalesce(${reviewRequests.dueAt}, ${tasks.dueAt}, '9999-12-31T23:59:59.999999Z'::timestamptz)`,
};

/** Lists by name: lower case, cut to a fixed length, in "C" order (HUB-PLAN §5.2). */
const byName = (name: string, column: AnyColumn): NamedSortKey => ({
  name,
  kind: "text",
  expression: sql`(left(lower(${column}), ${sql.raw(String(TEXT_SORT_KEY_LENGTH))}) collate "C")`,
});
export const projectName = byName("project_name", projects.name);
export const clientName = byName("client_name", clients.name);
export const projectFileName = byName("project_file_name", projectFiles.name);
export const deliverableName = byName("deliverable_name", deliverables.name);

/** `count(*)` of the rows that match `condition`. */
export function countWhere(condition: SQL): SQL<number> {
  return sql<number>`count(*) filter (where ${condition})::int`;
}

/** The first `length` characters; null stays null. */
export function startOf(column: AnyColumn, length: number): SQL<string | null> {
  return sql<string | null>`left(${column}, ${length}::int)`;
}

/** Sum of a column, 0 when there are no rows. */
export function sumOrZero(column: AnyColumn): SQL<number> {
  return sql<number>`coalesce(sum(${column}), 0)::bigint`.mapWith(Number);
}

/** Largest value of a column, `fallback` when there are no rows. */
export function maxOr(column: AnyColumn, fallback: number): SQL<number> {
  return sql<number>`coalesce(max(${column}), ${fallback}::int)::int`;
}

/** `column` is later than `since`; every row matches when `since` is null. */
export function newerThan(column: AnyColumn, since: AnyColumn): SQL {
  return sql`${column} > coalesce(${since}, to_timestamp(0))`;
}

export function equalsIgnoreCase(column: AnyColumn, value: string): SQL {
  return sql`lower(${column}) = lower(${value})`;
}

/**
 * English full-text match on `title` (plus `body`), or a case-insensitive
 * pattern match on `title`.
 */
export function matchesText(input: {
  title: AnyColumn;
  body?: AnyColumn;
  query: string;
  likePattern: string;
}): SQL {
  const document = input.body
    ? sql`${input.title} || ' ' || coalesce(${input.body}, '')`
    : sql`${input.title}`;
  return or(
    sql`to_tsvector('english', ${document}) @@ plainto_tsquery('english', ${input.query})`,
    ilike(input.title, input.likePattern),
  )!;
}

/**
 * The outer `deliverables` row has a version clients and guests may see: live,
 * client-visible and not trashed (the loader's `hasClientVisibleVersion`).
 */
export function hasClientVisibleVersion(): SQL {
  return sql`exists (select 1 from ${versions} where ${versions.workspaceId} = ${deliverables.workspaceId}
    and ${versions.deliverableId} = ${deliverables.id} and ${versions.isClientVisible}
    and ${versions.deletedAt} is null and ${versions.processingStatus} <> 'trashed')`;
}

/**
 * The outer `projects` row holds something a client may open: a live deliverable
 * with a client-visible version. Archived ones count until B6h decides that rule.
 */
export function projectHasClientVisibleWork(): SQL {
  return sql`exists (select 1 from ${deliverables} where ${deliverables.workspaceId} = ${projects.workspaceId}
    and ${deliverables.projectId} = ${projects.id} and ${deliverables.deletedAt} is null
    and ${hasClientVisibleVersion()})`;
}

/**
 * Any version was ever committed for the outer `deliverables` row; soft-deleted
 * ones count. False only for a planned video (FOLDERS-V2-AND-HIERARCHY-PLAN §7.5).
 */
export function hasVersion(): SQL {
  return sql`exists (select 1 from ${versions} where ${versions.workspaceId} = ${deliverables.workspaceId}
    and ${versions.deliverableId} = ${deliverables.id})`;
}

/**
 * Where a video stands: approved inside and not sent to the client yet; else its
 * task's category or, without a task, its review in the same words. The query
 * left-joins `tasks` and `workflow_statuses`.
 */
export const videoStatus: SQL<EditedStatus> = sql<EditedStatus>`case when ${deliverables.status} = 'internal_approved' then 'ready_to_send' else coalesce(${workflowStatuses.systemCategory}, case
  when ${deliverables.deliveredAt} is not null then 'delivered'
  when ${deliverables.status} in ('in_review', 'approved', 'changes_requested') then ${deliverables.status}
  when ${hasVersion()} then 'in_progress'
  else 'backlog' end) end`;

/** The project of the outer `deliverables` row has no client, or is this client's. */
export function deliverableProjectOpenToClient(clientId: string): SQL {
  return sql`exists (select 1 from ${projects} where ${projects.workspaceId} = ${deliverables.workspaceId}
    and ${projects.id} = ${deliverables.projectId}
    and (${projects.clientId} is null or ${projects.clientId} = ${clientId}))`;
}
