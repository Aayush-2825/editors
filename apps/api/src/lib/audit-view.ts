/**
 * B8, how an audit row is shown to the owner and the managers of its workspace:
 * who did it, to what, and what changed. A row holds more than they may read
 * (payment references, reasons, addresses, the platform's people), so everything
 * here is named one by one: what is not named is not shown.
 */
import { visibleProjectIds, type PolicyContext } from "@repo/authz";
import {
  and,
  auditLogs,
  clients,
  comments,
  deliverables,
  eq,
  guestIdentities,
  inArray,
  invitations,
  keyset,
  like,
  not,
  projectContainers,
  projectFiles,
  projects,
  rawFolders,
  removedMemberName,
  reviewRequests,
  scripts,
  shareLinks,
  tasks,
  uploadSessions,
  users,
  versions,
  workflowStatuses,
  workspaceMembers,
  type ScopedRepository,
} from "@repo/db";
import type { AuditActor, AuditChange, AuditTarget } from "@repo/shared";

type Row = typeof auditLogs.$inferSelect & { readonly removedName: string | null };
type Metadata = Record<string, unknown>;

/** Enumerated words and flags: never free text, a person's address or a size. */
const SHOWN = ["assigned", "cause", "command", "decision", "granted", "isFinal", "mode", "outcome", "role", "rule", "scope", "stage"];
/** Amounts and storage are the owner's alone. */
const SHOWN_TO_OWNERS = [
  "amountCents", "currency", "gigabytes", "graceDays", "method", "priceCents", "rateCents", "storageGb", "storagePricePerGbCents",
];

/** Where an action keeps what it changed: `[from, to]`, a dot for one level down. */
const CHANGES: Record<string, readonly [string, string]> = {
  "billing.grace_extended": ["from", "until"],
  "member.role_updated": ["previousRole", "nextRole"],
  "project_container.renamed": ["from", "to"],
  "project_file.renamed": ["from", "to"],
  "raw_folder.renamed": ["from", "to"],
  "review_request.cancelled": ["version.from", "version.to"],
  "review_request.completed": ["version.from", "version.to"],
  "review_request.created": ["version.from", "version.to"],
  "review_request.decided": ["before", "after"],
  "review_request.superseded": ["version.from", "version.to"],
  "task.moved": ["fromCategory", "toCategory"],
  "version.client_visibility_changed": ["before", "after"],
  "version.download_access_changed": ["before", "after"],
  "version.ready": ["processingStatus.from", "processingStatus.to"],
  "workspace.grace_read_only": ["previousStatus", "nextStatus"],
  "workspace.past_due": ["previousStatus", "nextStatus"],
  "workspace.payment_recorded": ["previousStatus", "nextStatus"],
  "workspace.setup_fee_recorded": ["from", "to"],
  "workspace.status_updated": ["previousStatus", "nextStatus"],
};

const isObject = (value: unknown): value is Metadata => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const at = (metadata: Metadata, path: string): unknown =>
  path.split(".").reduce<unknown>((value, key) => (isObject(value) ? value[key] : undefined), metadata);

function changeOf({ action, metadata }: Row): AuditChange | null {
  const paths = Object.hasOwn(CHANGES, action) ? CHANGES[action] : undefined;
  if (!paths) return null;
  const [from, to] = paths.map((path) => at(metadata, path));
  const plain = (value: unknown) => typeof value === "string" || typeof value === "boolean";
  return plain(from) && plain(to) ? ({ from, to } as AuditChange) : null;
}

const shownOf = (metadata: Metadata, owner: boolean): Metadata =>
  Object.fromEntries(
    [...SHOWN, ...(owner ? SHOWN_TO_OWNERS : [])].flatMap((key) => {
      const value = metadata[key];
      return ["string", "number", "boolean"].includes(typeof value) ? [[key, value]] : [];
    }),
  );

/** Written by the console alone. An invoice may be the owner's own order, so it is not among these. */
const byConsole = (action: string) =>
  action.startsWith("workspace.") ||
  ["billing.grace_extended", "billing.invoice_voided", "billing.payment_recorded"].includes(action);

/** Who acted when no user did. Rows older than `metadata.actor` name their guest elsewhere, or no one. */
function withoutUser({ action, metadata, targetId }: Row): { kind: "guest" | "system"; id: string | null } {
  const named = [metadata.actor, metadata.decidedBy].find(isObject);
  if (named?.kind === "guest") return { kind: "guest", id: text(named.id) };
  if (named?.kind === "system") return { kind: "system", id: text(named.id) };
  if (action === "guest.verified") return { kind: "guest", id: targetId };
  if ("guestIdentityId" in metadata) return { kind: "guest", id: text(metadata.guestIdentityId) };
  return { kind: "system", id: text(metadata.cause) ?? "system" };
}

interface Found {
  readonly name?: string | null;
  readonly projectId?: string | null;
  readonly deliverableId?: string | null;
  readonly versionId?: string | null;
  readonly taskId?: string | null;
}

/**
 * What each kind of target is called and where it is. The repository reads one
 * workspace, so an id that belongs to another finds nothing.
 */
const LOOKUPS: Record<string, (repo: ScopedRepository, ids: string[]) => Promise<(Found & { id: string })[]>> = {
  client: (repo, ids) => repo.select({ id: clients.id, name: clients.name }).from(clients).where(inArray(clients.id, ids)),
  comment: (repo, ids) =>
    repo.select({ id: comments.id, versionId: comments.versionId, taskId: comments.taskId }).from(comments).where(inArray(comments.id, ids)),
  deliverable: (repo, ids) =>
    repo
      .select({ id: deliverables.id, name: deliverables.name, projectId: deliverables.projectId, deliverableId: deliverables.id })
      .from(deliverables)
      .where(inArray(deliverables.id, ids)),
  guest: (repo, ids) =>
    repo.select({ id: guestIdentities.id, name: guestIdentities.displayName }).from(guestIdentities).where(inArray(guestIdentities.id, ids)),
  invitation: (repo, ids) => repo.select({ id: invitations.id, name: invitations.email }).from(invitations).where(inArray(invitations.id, ids)),
  member: (repo, ids) =>
    repo
      .select({ id: workspaceMembers.id, name: users.name })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(inArray(workspaceMembers.id, ids)),
  project: (repo, ids) =>
    repo.select({ id: projects.id, name: projects.name, projectId: projects.id }).from(projects).where(inArray(projects.id, ids)),
  project_container: (repo, ids) =>
    repo.select({ id: projectContainers.id, name: projectContainers.name }).from(projectContainers).where(inArray(projectContainers.id, ids)),
  project_file: (repo, ids) =>
    repo
      .select({ id: projectFiles.id, name: projectFiles.name, projectId: projectFiles.projectId })
      .from(projectFiles)
      .where(inArray(projectFiles.id, ids)),
  raw_folder: (repo, ids) =>
    repo.select({ id: rawFolders.id, name: rawFolders.name, projectId: rawFolders.projectId }).from(rawFolders).where(inArray(rawFolders.id, ids)),
  review_request: (repo, ids) =>
    repo
      .select({
        id: reviewRequests.id,
        projectId: reviewRequests.projectId,
        deliverableId: reviewRequests.deliverableId,
        versionId: reviewRequests.versionId,
      })
      .from(reviewRequests)
      .where(inArray(reviewRequests.id, ids)),
  script: (repo, ids) =>
    repo.select({ id: scripts.id, name: scripts.title, projectId: scripts.projectId }).from(scripts).where(inArray(scripts.id, ids)),
  share_link: (repo, ids) =>
    repo
      .select({ id: shareLinks.id, projectId: shareLinks.projectId, deliverableId: shareLinks.deliverableId })
      .from(shareLinks)
      .where(inArray(shareLinks.id, ids)),
  task: (repo, ids) =>
    repo.select({ id: tasks.id, name: tasks.title, projectId: tasks.projectId, taskId: tasks.id }).from(tasks).where(inArray(tasks.id, ids)),
  upload_session: (repo, ids) =>
    repo.select({ id: uploadSessions.id, projectId: uploadSessions.projectId }).from(uploadSessions).where(inArray(uploadSessions.id, ids)),
  version: (repo, ids) =>
    repo
      .select({ id: versions.id, versionId: versions.id, deliverableId: versions.deliverableId })
      .from(versions)
      .where(inArray(versions.id, ids)),
  workflow_status: (repo, ids) =>
    repo.select({ id: workflowStatuses.id, name: workflowStatuses.label }).from(workflowStatuses).where(inArray(workflowStatuses.id, ids)),
};
/** Older names of the same things, still written. */
const SAME_AS: Record<string, string> = { video_asset: "deliverable", video_version: "version" };
const lookupOf = (type: string) => (Object.hasOwn(SAME_AS, type) ? SAME_AS[type]! : type);

async function find(repo: ScopedRepository, type: string, ids: Iterable<string | null | undefined>): Promise<Map<string, Found>> {
  const wanted = [...new Set([...ids].filter((id): id is string => typeof id === "string"))];
  if (wanted.length === 0 || !Object.hasOwn(LOOKUPS, type)) return new Map();
  return new Map((await LOOKUPS[type]!(repo, wanted)).map(({ id, ...found }) => [id, found]));
}

/** One lookup per kind of thing on the page, whatever its length. */
async function targetsOf(repo: ScopedRepository, policy: PolicyContext, rows: readonly Row[]): Promise<AuditTarget[]> {
  const byType = new Map<string, Map<string, Found>>();
  for (const type of new Set(rows.map((row) => lookupOf(row.targetType ?? "workspace")))) {
    byType.set(type, await find(repo, type, rows.filter((row) => row.targetType && lookupOf(row.targetType) === type).map((row) => row.targetId)));
  }
  // What the target itself says, else what the row noted: the target may be gone.
  const places = rows.map(({ metadata, targetType, targetId, removedName }): Found => {
    const own = byType.get(lookupOf(targetType ?? "workspace"))?.get(targetId ?? "");
    return {
      name: own?.name ?? (own ? null : (removedName ?? text(metadata.name) ?? text(metadata.title))),
      projectId: own?.projectId ?? text(metadata.projectId),
      deliverableId: own?.deliverableId ?? text(metadata.deliverableId) ?? text(metadata.assetId),
      versionId: own?.versionId ?? text(metadata.versionId),
      taskId: own?.taskId ?? null,
    };
  });
  const versionsFound = await find(repo, "version", places.map((place) => place.versionId));
  const tasksFound = await find(repo, "task", places.map((place) => place.taskId));
  const deliverableIdOf = (place: Found) => (place.versionId ? versionsFound.get(place.versionId)?.deliverableId : null) ?? place.deliverableId;
  const deliverablesFound = await find(repo, "deliverable", places.map(deliverableIdOf));
  const projectIdOf = (place: Found) =>
    deliverablesFound.get(deliverableIdOf(place) ?? "")?.projectId ?? tasksFound.get(place.taskId ?? "")?.projectId ?? place.projectId;
  const projectsFound = await find(repo, "project", places.map(projectIdOf));
  const visible = visibleProjectIds(policy);

  return places.map((place, index) => {
    const row = rows[index]!;
    const deliverable = deliverablesFound.get(deliverableIdOf(place) ?? "");
    const project = projectsFound.get(projectIdOf(place) ?? "");
    const shown = !project?.projectId || visible === null || visible.includes(project.projectId);
    return {
      type: row.targetType ?? "workspace",
      id: row.targetId ?? repo.workspaceId,
      name: shown ? (place.name ?? deliverable?.name ?? tasksFound.get(place.taskId ?? "")?.name ?? null) : null,
      projectId: shown ? (project?.projectId ?? null) : null,
      projectName: shown ? (project?.name ?? null) : null,
      deliverableId: shown ? (deliverable?.deliverableId ?? null) : null,
      versionId: shown && place.versionId && versionsFound.has(place.versionId) ? place.versionId : null,
    };
  });
}

async function actorsOf(repo: ScopedRepository, rows: readonly Row[]): Promise<AuditActor[]> {
  const userIds = [...new Set(rows.flatMap((row) => row.actorUserId ?? []))];
  const people = userIds.length
    ? await repo
        .selectDistinct({ id: users.id, name: users.name, admin: users.isPlatformAdmin })
        .from(auditLogs)
        .innerJoin(users, eq(users.id, auditLogs.actorUserId))
        .where(inArray(auditLogs.id, rows.map((row) => row.id)))
    : [];
  const members = userIds.length
    ? await repo
        .select({ userId: workspaceMembers.userId, clientId: workspaceMembers.clientId })
        .from(workspaceMembers)
        .where(inArray(workspaceMembers.userId, userIds))
    : [];
  const guests = await find(repo, "guest", rows.map((row) => (row.actorUserId ? null : withoutUser(row).id)));
  return rows.map((row) => {
    if (!row.actorUserId) {
      const { kind, id } = withoutUser(row);
      return { kind, id, name: kind === "guest" && id ? (guests.get(id)?.name ?? null) : null };
    }
    const person = people.find(({ id }) => id === row.actorUserId);
    const member = members.find(({ userId }) => userId === row.actorUserId);
    if (byConsole(row.action) || (person?.admin && !member)) return { kind: "platform", id: null, name: null };
    return { kind: member?.clientId ? "client" : "member", id: row.actorUserId, name: person?.name ?? null };
  });
}

/**
 * One page, newest first. What the platform and the owner settle between them
 * (plan, invoices, lock) is left out of a manager's list in the query, so their
 * pages are full. Callers authorize `view_team` first.
 */
export async function auditPage(
  repo: ScopedRepository,
  policy: PolicyContext,
  { owner, limit, offset = 0, cursor }: { owner: boolean; limit: number; offset?: number; cursor?: string },
) {
  const keys = keyset({
    list: "audit-logs",
    filters: { owner: String(owner) },
    sortBy: auditLogs.createdAt,
    id: auditLogs.id,
    direction: "desc",
    limit,
    cursor,
  });
  const found = await repo
    .select({ row: auditLogs, removedName: removedMemberName(), cursorKey: keys.key })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.workspaceId, repo.workspaceId),
        owner ? undefined : and(not(like(auditLogs.action, "billing.%")), not(like(auditLogs.action, "workspace.%"))),
        keys.after,
      ),
    )
    .orderBy(...keys.orderBy)
    .limit(keys.fetch)
    .offset(offset);
  const { items, nextCursor } = keys.page(found, ({ row }) => row.id);
  const rows = items.map(({ row, removedName }) => ({ ...row, removedName }));
  const targets = await targetsOf(repo, policy, rows);
  const actors = await actorsOf(repo, rows);
  const entries = rows.map((row, index) => ({
    id: row.id,
    workspaceId: row.workspaceId,
    actorUserId: actors[index]!.kind === "platform" ? null : row.actorUserId,
    action: row.action,
    targetType: row.targetType,
    targetId: row.targetId,
    // Kept for the page of today; where someone signs in from is not for this list.
    ipAddress: null,
    userAgent: null,
    metadata: shownOf(row.metadata, owner),
    createdAt: row.createdAt,
    actor: actors[index]!,
    target: targets[index]!,
    change: changeOf(row),
  }));
  return { entries, nextCursor };
}
