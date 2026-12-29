/**
 * The SQL that apps need beyond the predicate helpers of §5.3, as named
 * expressions, so that the raw `sql` template stays inside this package.
 * Values are always bound as parameters.
 */
import { eq, ilike, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { GRACE_PERIOD_DAYS, TEXT_SORT_KEY_LENGTH, type EditedStatus } from "@repo/shared";
import type { NamedSortKey } from "./pagination.js";
import { canvases, channelMembers, messages, storyboards, storyboardVersions,
  auditLogs,
  clients,
  commentMentions,
  comments,
  deliverables,
  emailDeliveries,
  guestIdentities,
  guestSessions,
  shareLinks,
  projectFiles,
  projects,
  reviewRequests,
  scriptMembers,
  scripts,
  scriptVersions,
  tasks,
  users,
  versions,
  workflowStatuses,
  workspaceInvoices,
  workspaceMembers,
} from "./schema/tables.js";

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
/** A card's place in its lane (HUB-PLAN §2.3a): the key itself, in byte order. */
export const taskPlace: NamedSortKey = {
  name: "task_place",
  kind: "text",
  expression: sql`(left(${tasks.position}, ${sql.raw(String(TEXT_SORT_KEY_LENGTH))}) collate "C")`,
};

/** `count(*)` of the rows that match `condition`. */
export function countWhere(condition: SQL): SQL<number> {
  return sql<number>`count(*) filter (where ${condition})::int`;
}

/** The first `length` characters; null stays null. */
export function startOf(column: AnyColumn, length: number): SQL<string | null> {
  return sql<string | null>`left(${column}, ${length}::int)`;
}

/** The time already there, else now: a second mark keeps the first. */
export function coalesceNow(column: AnyColumn): SQL {
  return sql`coalesce(${column}, now())`;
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
 * Clients and guests may see the outer `deliverables` row, by what it is: it is not
 * archived, and has a version for them, live, client-visible and not trashed. The
 * same rule as `clientContentVisibility` in `@repo/authz`.
 */
export function shownToClients(): SQL {
  return sql`(not ${deliverables.isArchived} and exists (select 1 from ${versions} where ${versions.workspaceId} = ${deliverables.workspaceId}
    and ${versions.deliverableId} = ${deliverables.id} and ${versions.isClientVisible}
    and ${versions.deletedAt} is null and ${versions.processingStatus} <> 'trashed'))`;
}

/** The outer `projects` row holds something a client may open: a live deliverable that is `shownToClients`. */
export function projectHasClientVisibleWork(): SQL {
  return sql`${projects.deletedAt} is null and exists (select 1 from ${deliverables} where ${deliverables.workspaceId} = ${projects.workspaceId}
    and ${deliverables.projectId} = ${projects.id} and ${deliverables.deletedAt} is null
    and ${shownToClients()})`;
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
 * The outer row's project is not deleted; a row without a project passes. For a
 * query that does not join `projects`: one that does asks `projects.deleted_at`.
 *
 * A scalar subquery on purpose: `not exists` becomes a join, which reorders rows
 * that tie on a list's sort column, and a limit then returns other rows.
 */
export function inLiveProject(projectId: AnyColumn): SQL {
  return sql`(select ${projects.deletedAt} from ${projects} where ${projects.id} = ${projectId}) is null`;
}

/**
 * Who the outer `comments` row names, or null for nobody: beside the comment, so that reading
 * names costs no query of its own. Only in a query that joins (see `scriptWasReviewed`).
 */
export function commentMentionList(): SQL<{ userId: string; name: string }[] | null> {
  return sql`(select jsonb_agg(jsonb_build_object('userId', ${users.id}, 'name', ${users.name}) order by ${commentMentions.createdAt}, ${commentMentions.userId})
    from ${commentMentions} inner join ${users} on ${users.id} = ${commentMentions.userId}
    where ${commentMentions.workspaceId} = ${comments.workspaceId} and ${commentMentions.commentId} = ${comments.id})`;
}

/** The outer `scripts` row is shared with this person by name; for nobody, false. */
export function scriptSharedWith(userId: string | null): SQL<boolean> {
  if (userId === null) return sql<boolean>`false`;
  return sql<boolean>`exists (select 1 from ${scriptMembers} where ${scriptMembers.workspaceId} = ${scripts.workspaceId}
    and ${scriptMembers.scriptId} = ${scripts.id} and ${scriptMembers.userId} = ${userId})`;
}

/**
 * A review was ever asked for of a version of the outer `scripts` row. In a `where`, or in a query
 * that joins: a column list of one table alone is written without the table's name, and `id` would
 * be the inner row's.
 */
export function scriptWasReviewed(): SQL<boolean> {
  return sql<boolean>`exists (select 1 from ${reviewRequests} where ${reviewRequests.workspaceId} = ${scripts.workspaceId}
    and ${reviewRequests.scriptId} = ${scripts.id})`;
}

/** The same of the outer `storyboards` row (`HAS_REVIEW_HISTORY`). */
export function storyboardWasReviewed(): SQL<boolean> {
  return sql<boolean>`exists (select 1 from ${reviewRequests} where ${reviewRequests.workspaceId} = ${storyboards.workspaceId}
    and ${reviewRequests.storyboardId} = ${storyboards.id})`;
}

/** The `script_versions` row was published: a person did it and its content is fixed. Else it is a snapshot. */
export function publishedScriptVersion(): SQL<boolean> {
  return sql<boolean>`(${scriptVersions.reason} = 'manual' and ${scriptVersions.content} is not null) is true`;
}

/** The outer `script_versions` row is the newest of its script that is shown to clients. */
export function latestShownScriptVersion(): SQL<boolean> {
  return sql<boolean>`(${scriptVersions.isClientVisible} and ${publishedScriptVersion()} and not exists (select 1 from ${scriptVersions} later
    where later.workspace_id = ${scriptVersions.workspaceId} and later.script_id = ${scriptVersions.scriptId} and later.version_number > ${scriptVersions.versionNumber}
    and later.is_client_visible and later.reason = 'manual' and later.content is not null))`;
}

/** For a query over `storyboard_versions`: the newest version of its board that the client may see. */
export function latestShownStoryboardVersion(): SQL<boolean> {
  return sql<boolean>`(${storyboardVersions.isClientVisible} and not exists (select 1 from ${storyboardVersions} later
    where later.workspace_id = ${storyboardVersions.workspaceId} and later.storyboard_id = ${storyboardVersions.storyboardId}
    and later.version_number > ${storyboardVersions.versionNumber} and later.is_client_visible))`;
}

/**
 * An id as text in byte order: one keyset over rows of several tables, whose ids
 * are of different types, compares and merges them the same way.
 */
export function textId(column: AnyColumn): AnyColumn {
  return sql`${column}::text collate "C"` as unknown as AnyColumn;
}

/** The outer `share_links` row points at nothing deleted. */
export function linkTargetIsLive(): SQL {
  return sql`${inLiveProject(shareLinks.projectId)} and not exists (select 1 from ${deliverables}
    where ${deliverables.id} = ${shareLinks.deliverableId}
    and (${deliverables.deletedAt} is not null or not (${inLiveProject(deliverables.projectId)})))
    and not exists (select 1 from ${scripts} where ${scripts.id} = ${shareLinks.scriptId}
    and (${scripts.deletedAt} is not null or not (${inLiveProject(scripts.projectId)})))
    and not exists (select 1 from ${storyboards} where ${storyboards.id} = ${shareLinks.storyboardId}
    and (${storyboards.deletedAt} is not null or not (${inLiveProject(storyboards.projectId)})))
    and not exists (select 1 from ${canvases} where ${canvases.id} = ${shareLinks.canvasId}
    and not (${inLiveProject(canvases.projectId)}))`;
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

/** The project of the outer `deliverables` row is live, and has no client or is this client's. */
export function deliverableProjectOpenToClient(clientId: string): SQL {
  return projectOpenToClient(deliverables, clientId);
}

/** The same of the outer `storyboards` row. */
export function storyboardProjectOpenToClient(clientId: string): SQL {
  return projectOpenToClient(storyboards, clientId);
}

/** The same of the outer `scripts` row; one without a project is open to no client. */
export function scriptProjectOpenToClient(clientId: string): SQL {
  return projectOpenToClient(scripts, clientId);
}

function projectOpenToClient(of: typeof deliverables | typeof scripts | typeof storyboards, clientId: string): SQL {
  return sql`exists (select 1 from ${projects} where ${projects.workspaceId} = ${of.workspaceId}
    and ${projects.id} = ${of.projectId}
    and ${projects.deletedAt} is null and (${projects.clientId} is null or ${projects.clientId} = ${clientId}))`;
}

/** The outer `email_deliveries` row is the last mail to its recipient about its share link. */
export function isLatestLinkMail(): SQL {
  return sql`not exists (select 1 from ${emailDeliveries} later where later.workspace_id = ${emailDeliveries.workspaceId}
    and later.share_link_id = ${emailDeliveries.shareLinkId} and later.recipient = ${emailDeliveries.recipient}
    and (later.created_at, later.id) > (${emailDeliveries.createdAt}, ${emailDeliveries.id}))`;
}

const sessionsOfGuest = sql`from ${guestSessions} where ${guestSessions.workspaceId} = ${guestIdentities.workspaceId}
  and ${guestSessions.shareLinkId} = ${guestIdentities.shareLinkId} and ${guestSessions.guestIdentityId} = ${guestIdentities.id}`;

/** The outer `guest_identities` row proved its address in one of its sessions. */
export const guestVerified: SQL<boolean> = sql<boolean>`exists (select 1 ${sessionsOfGuest} and ${guestSessions.verifiedAt} is not null)`;

/**
 * The name staff read for the outer `guest_identities` row: the one given where the
 * address was proved, else the last one given. The identity's own is the first ever
 * typed, by anyone, and stands in only for guests from before sessions.
 */
export const latestGuestName: SQL<string> = sql<string>`coalesce((select ${guestSessions.displayName} ${sessionsOfGuest}
  order by ${guestSessions.verifiedAt} is not null desc, ${guestSessions.createdAt} desc limit 1), ${guestIdentities.displayName})`;

/** How long an opening of a version by someone outside stands before the next is written down. */
export const VERSION_OPENED_EVERY_SECONDS = 15;
/**
 * An opening counts against a note written up to this much later: it may be the
 * last one written down, and its reader reads a little after it. More than the above.
 */
const OPENED_MARGIN_SECONDS = 30;

/** `versions.external_opened_at` as written down now; by the clock, as the transaction may have waited. */
export const versionOpenedNow = () => sql<Date>`clock_timestamp()`;

/** A version whose opening now is to be written down. */
export const versionOpeningDue = () =>
  sql`(${versions.externalOpenedAt} is null or ${versions.externalOpenedAt} < now() - ${VERSION_OPENED_EVERY_SECONDS} * interval '1 second')`;

/**
 * When the outer plan invoice, still unpaid, locks its workspace: seven days after it was
 * due (Q2: also for a failed payment), or on the date a platform admin gave it.
 */
/** Only a plan invoice chases its workspace and locks it: not a storage order, not the setup fee. */
export const invoiceCanLock = () => eq(workspaceInvoices.kind, "plan");

export const invoiceLocksAt = () =>
  sql<Date>`coalesce(${workspaceInvoices.graceUntil}, ${workspaceInvoices.dueAt} + ${GRACE_PERIOD_DAYS * 24} * interval '1 hour')`;

/**
 * The outer comment's author has left the workspace, and was a client as far as
 * is known: their removal says which role they had. One it says nothing about
 * counts as a client, so that a note is never taken back wrongly.
 */
export const commentAuthorLeftOutside = () =>
  sql`(${comments.authorUserId} is not null
    and not exists (select 1 from ${workspaceMembers} where ${workspaceMembers.workspaceId} = ${comments.workspaceId} and ${workspaceMembers.userId} = ${comments.authorUserId})
    and coalesce((select ${auditLogs.metadata} ->> 'removedRole' from ${auditLogs}
      where ${auditLogs.workspaceId} = ${comments.workspaceId} and ${auditLogs.action} = 'member.removed'
        and ${auditLogs.metadata} ->> 'removedUserId' = ${comments.authorUserId}
      order by ${auditLogs.createdAt} desc, ${auditLogs.id} desc limit 1), 'client_reviewer') = 'client_reviewer')`;

/** The name of the person an outer `member.removed` audit row took out of the workspace; their membership is gone. */
export const removedMemberName = () =>
  sql<string | null>`(select ${users.name} from ${users} where ${auditLogs.action} = 'member.removed' and ${users.id} = ${auditLogs.metadata} ->> 'removedUserId')`;

/** The role the actor of an outer audit row had when they were last removed from its workspace. */
export const actorRemovedRole = () => {
  const removal = alias(auditLogs, "removal");
  return sql<string | null>`(select ${removal.metadata} ->> 'removedRole' from ${auditLogs} as ${removal}
    where ${removal.workspaceId} = ${auditLogs.workspaceId} and ${removal.action} = 'member.removed'
      and ${removal.metadata} ->> 'removedUserId' = ${auditLogs.actorUserId}
    order by ${removal.createdAt} desc, ${removal.id} desc limit 1)`;
};

/** The version was opened by someone outside after this comment on it was written, or may have been. */
export const versionOpenedSinceComment = () =>
  sql`(${versions.externalOpenedAt} is not null and ${versions.externalOpenedAt} > ${comments.createdAt} - ${OPENED_MARGIN_SECONDS} * interval '1 second')`;

/** The latest of a timestamp column over the group. */
export function latest(column: AnyColumn): SQL<Date | null> {
  return sql<Date | null>`max(${column})`.mapWith((value: string) => column.mapFromDriverValue(value) as Date);
}

/** Who a delivery counts for: the editor it pays, else its task's assignee. The query joins the task. */
export const deliveryCredit: SQL<string | null> = sql<string | null>`coalesce(${deliverables.payableEditorId}, ${tasks.assigneeId})`;

/** The JSON object in `column` has a value under `key`. */
export function hasField(column: AnyColumn, key: string): SQL {
  return sql`${column} ->> ${key} is not null`;
}

/** For one update of many rows: each named row's own value, every other row what it holds. */
export function valuePerRow<T>(id: AnyColumn, column: AnyColumn, values: ReadonlyArray<readonly [string, T]>): SQL<T> {
  const branches = values.map(([key, value]) => sql`when ${key} then ${value}`);
  return sql<T>`case ${id} ${sql.join(branches, sql` `)} else ${column} end`;
}

/** The next `row_version` of every row an update touches. */
export function oneMore(column: AnyColumn): SQL<number> {
  return sql<number>`${column} + 1`;
}

/** The outer `messages` row is past the mark in the joined `channel_members` row; no row reads nothing. */
export function unreadMessage(): SQL {
  return sql`${messages.seq} > coalesce(${channelMembers.lastReadSeq}, 0)`;
}

/** The larger of the column and `value`: a mark never goes back. */
export function atLeast(column: AnyColumn, value: number): SQL<number> {
  return sql<number>`greatest(${column}, ${value}::int)`;
}
