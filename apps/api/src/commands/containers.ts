/**
 * Changes to Tree A (FOLDERS-V2-AND-HIERARCHY-PLAN §2, §4). Every structural change
 * under one client is serialised on that client's row, so what is judged below the
 * lock (parent, depth, counts, emptiness) cannot change before the commit.
 *
 * Lock order: root (`workspaces`, then `clients`) → member rows → project.
 */
import {
  and,
  auditLogs,
  clients,
  count,
  eq,
  generateId,
  inArray,
  isNotNull,
  isNull,
  projectContainers,
  projects,
  workspaces,
  type ScopedRepository,
} from "@repo/db";
import { CONTAINER_LIMITS, NO_CLIENT_ROOT } from "@repo/shared";
import { ApiHttpError, isUniqueViolation } from "../lib/errors.js";
import type { Complete } from "../lib/idempotency.js";
import { AuthzDeniedError } from "../middleware/authz.js";
import { assertFresh, NOT_DELETED, pastPurge, restoreConflict, versioned, type AuditSource } from "./support.js";

type ContainerRow = typeof projectContainers.$inferSelect;

const PURGE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

/** The same answer as for a container that never was. */
const containerGone = () => new AuthzDeniedError({ allow: false, status: 404, reason: "not_found" });
const clientGone = () => new ApiHttpError(404, "CLIENT_NOT_FOUND", "Client organization not found in this workspace.");
const depthLimit = () => new ApiHttpError(422, "CONTAINER_DEPTH_LIMIT", "Folders can go five levels deep.");
const moveInvalid = () =>
  new ApiHttpError(422, "CONTAINER_MOVE_INVALID", "A folder cannot move into itself or to another client.");
const projectMoved = () =>
  new ApiHttpError(409, "PROJECT_MOVED", "Someone else moved this project. Showing where it is now.");

const toContainerWire = (row: ContainerRow) => ({
  nodeType: "container" as const,
  id: row.id,
  parentId: row.parentId,
  name: row.name,
  rowVersion: row.rowVersion,
});

/**
 * Locks what the changes under these clients are serialised on, to the commit:
 * `workspaces` for the "No client" root (null), then the client rows in ascending
 * id. FOR NO KEY UPDATE, so that ordinary inserts under the client do not wait.
 */
export async function lockRoots(tx: ScopedRepository, clientIds: readonly (string | null)[]): Promise<void> {
  if (clientIds.includes(null)) {
    await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, tx.workspaceId)).for("no key update");
  }
  const ids = [...new Set(clientIds.filter((id) => id !== null))];
  if (ids.length === 0) return;
  const found = await tx
    .select({ id: clients.id })
    .from(clients)
    .where(inArray(clients.id, ids))
    .orderBy(clients.id)
    .for("no key update");
  if (found.length < ids.length) throw clientGone();
}

/** The live container, read under its root's lock. */
async function liveContainer(tx: ScopedRepository, id: string): Promise<ContainerRow> {
  const [row] = await tx
    .select()
    .from(projectContainers)
    .where(and(eq(projectContainers.id, id), isNull(projectContainers.deletedAt)))
    .limit(1);
  if (!row) throw containerGone();
  return row;
}

/** Where a project may be filed: a live container of its own client. Call it under the root's lock. */
export async function assertPlaceFor(tx: ScopedRepository, containerId: string, clientId: string | null): Promise<void> {
  const container = await liveContainer(tx, containerId);
  if (container.clientId !== clientId) throw moveInvalid();
}

/** Room for one more under this parent and, for a new container, under this client. */
async function assertRoom(tx: ScopedRepository, at: { clientId: string | null; parentId: string | null; isNew: boolean }) {
  const rows = await tx
    .select({ parentId: projectContainers.parentId, total: count() })
    .from(projectContainers)
    .where(and(eq(projectContainers.rootKey, at.clientId ?? NO_CLIENT_ROOT), isNull(projectContainers.deletedAt)))
    .groupBy(projectContainers.parentId);
  const here = rows.find((row) => row.parentId === at.parentId)?.total ?? 0;
  const all = rows.reduce((sum, row) => sum + row.total, 0);
  if (here >= CONTAINER_LIMITS.perParent || (at.isNew && all >= CONTAINER_LIMITS.perClient)) {
    throw new ApiHttpError(409, "CONTAINER_LIMIT", "This client has the most folders it can have.");
  }
}

/** One live name per parent, whatever its case: the index decides, not a read before it. */
async function uniqueName<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!isUniqueViolation(error, ["project_containers_live_name_uidx"])) throw error;
    throw new ApiHttpError(409, "CONTAINER_NAME_TAKEN", "A folder with this name is already here.");
  }
}

const writeAudit = (
  tx: ScopedRepository,
  source: AuditSource,
  action: string,
  target: { type: "project_container" | "project"; id: string },
  metadata: Record<string, unknown>,
) =>
  tx.insert(auditLogs).values({
    ...source,
    id: generateId(),
    action,
    targetType: target.type,
    targetId: target.id,
    metadata,
  });

const update = (tx: ScopedRepository, row: ContainerRow, set: Partial<typeof projectContainers.$inferInsert>) =>
  versioned("project_container", toContainerWire, containerGone, () =>
    tx.updateVersioned(projectContainers, {
      id: row.id,
      expectedRowVersion: row.rowVersion,
      set: { ...set, updatedAt: new Date() },
    }),
  );

async function create(
  repo: ScopedRepository,
  input: { clientId: string | null; parentId: string | null; name: string; audit: AuditSource },
  complete: Complete,
) {
  const { clientId, parentId, name, audit } = input;
  return uniqueName(() =>
    repo.transaction(async (tx) => {
      await lockRoots(tx, [clientId]);
      const parent = parentId === null ? null : await liveContainer(tx, parentId);
      const depth = (parent?.depth ?? 0) + 1;
      if (depth > CONTAINER_LIMITS.depth) throw depthLimit();
      await assertRoom(tx, { clientId, parentId, isNew: true });
      const [row] = await tx
        .insert(projectContainers)
        .values({ id: generateId(), clientId, parentId, depth, name, createdById: audit.actorUserId })
        .returning();
      await writeAudit(tx, audit, "project_container.created", { type: "project_container", id: row!.id }, { name, clientId, parentId });
      const body = { container: toContainerWire(row!) };
      await complete(tx, body);
      return body;
    }),
  );
}

interface Change {
  readonly containerId: string;
  /** Of the container; it never changes, so a read before the lock is enough. */
  readonly clientId: string | null;
  readonly expectedRowVersion: number;
  readonly audit: AuditSource;
}

/** The container under its root's lock, still as the caller saw it. */
async function lockedContainer(tx: ScopedRepository, input: Change): Promise<ContainerRow> {
  await lockRoots(tx, [input.clientId]);
  const row = await liveContainer(tx, input.containerId);
  assertFresh("project_container", row, input.expectedRowVersion, toContainerWire);
  return row;
}

async function rename(repo: ScopedRepository, input: Change & { name: string }) {
  return uniqueName(() =>
    repo.transaction(async (tx) => {
      const row = await lockedContainer(tx, input);
      if (row.name === input.name) return { container: toContainerWire(row) };
      const updated = await update(tx, row, { name: input.name });
      await writeAudit(tx, input.audit, "project_container.renamed", { type: "project_container", id: row.id }, { from: row.name, to: input.name });
      return { container: toContainerWire(updated) };
    }),
  );
}

async function move(repo: ScopedRepository, input: Change & { parentId: string | null }) {
  const { parentId } = input;
  return uniqueName(() =>
    repo.transaction(async (tx) => {
      const row = await lockedContainer(tx, input);
      const target = parentId === null ? null : await liveContainer(tx, parentId);
      if (target && target.clientId !== row.clientId) throw moveInvalid();
      if (parentId === row.parentId) return { container: toContainerWire(row) };

      const subtree = await tx.containers.subtree(row.id);
      if (subtree.some((node) => node.id === parentId)) throw moveInvalid();
      const shift = (target?.depth ?? 0) + 1 - row.depth;
      if (Math.max(...subtree.map((node) => node.depth)) + shift > CONTAINER_LIMITS.depth) throw depthLimit();
      await assertRoom(tx, { clientId: row.clientId, parentId, isNew: false });

      await tx.containers.move({ id: row.id, expectedRowVersion: row.rowVersion, parentId, shift });
      await writeAudit(tx, input.audit, "project_container.moved", { type: "project_container", id: row.id }, { from: row.parentId, to: parentId });
      return { container: toContainerWire(await liveContainer(tx, row.id)) };
    }),
  );
}

/** Only an empty one. The row is detached, so that no live tree holds a deleted row (§2.5). */
async function remove(repo: ScopedRepository, input: Change) {
  return repo.transaction(async (tx) => {
    const row = await lockedContainer(tx, input);
    const inside = await Promise.all([
      tx
        .select({ id: projectContainers.id })
        .from(projectContainers)
        .where(and(eq(projectContainers.parentId, row.id), isNull(projectContainers.deletedAt)))
        .limit(1),
      // A deleted project is not inside: restoring it files it under the client.
      tx.select({ id: projects.id }).from(projects).where(and(eq(projects.containerId, row.id), isNull(projects.deletedAt))).limit(1),
    ]);
    if (inside.flat().length > 0) {
      throw new ApiHttpError(409, "CONTAINER_NOT_EMPTY", "Move or delete what is inside first.");
    }
    const now = new Date();
    await update(tx, row, {
      parentId: null,
      depth: 1,
      deletedFromId: row.parentId,
      deletedAt: now,
      deletedById: input.audit.actorUserId,
      purgeAfter: new Date(now.getTime() + PURGE_AFTER_MS),
    });
    await writeAudit(tx, input.audit, "project_container.deleted", { type: "project_container", id: row.id }, { name: row.name, parentId: row.parentId });
    return { deleted: true, containerId: row.id };
  });
}

/**
 * Back under the parent it was detached from while that one is live and has room
 * and no folder of that name; else under the client, where a taken name refuses.
 */
async function restore(repo: ScopedRepository, input: { containerId: string; audit: AuditSource }) {
  const gone = and(eq(projectContainers.id, input.containerId), isNotNull(projectContainers.deletedAt));
  return uniqueName(() =>
    repo.transaction(async (tx) => {
      const [seen] = await tx.select().from(projectContainers).where(gone).limit(1);
      if (!seen) throw containerGone();
      await lockRoots(tx, [seen.clientId]);
      const [row] = await tx.select().from(projectContainers).where(gone).limit(1);
      if (!row || pastPurge(row.purgeAfter)) throw containerGone();

      const live = await tx
        .select({ id: projectContainers.id, parentId: projectContainers.parentId, depth: projectContainers.depth, name: projectContainers.name })
        .from(projectContainers)
        .where(and(eq(projectContainers.rootKey, row.clientId ?? NO_CLIENT_ROOT), isNull(projectContainers.deletedAt)));
      if (live.length >= CONTAINER_LIMITS.perClient) {
        throw restoreConflict("This folder cannot be restored: the client has too many folders.");
      }
      const siblings = (parentId: string | null) => live.filter((other) => other.parentId === parentId);
      const fits = (parentId: string | null) =>
        siblings(parentId).length < CONTAINER_LIMITS.perParent &&
        !siblings(parentId).some((other) => other.name.toLowerCase() === row.name.toLowerCase());
      const former = live.find((other) => other.id === row.deletedFromId);
      const parent = former && former.depth < CONTAINER_LIMITS.depth && fits(former.id) ? former : null;
      if (!parent && !fits(null)) {
        throw restoreConflict("This folder cannot be restored: a folder of that name is in its place.");
      }

      await update(tx, row, { ...NOT_DELETED, parentId: parent?.id ?? null, depth: (parent?.depth ?? 0) + 1, deletedFromId: null });
      await writeAudit(tx, input.audit, "project_container.restored", { type: "project_container", id: row.id }, { name: row.name, parentId: parent?.id ?? null });
      return { restored: true, containerId: row.id };
    }),
  );
}

/**
 * Files a project in a container of its own client, or directly under it. It is no
 * work on the project, so `updated_at` and the order of `GET /projects` stay.
 */
async function place(
  repo: ScopedRepository,
  input: { projectId: string; containerId: string | null; expectedContainerId: string | null; audit: AuditSource },
) {
  const { projectId, containerId, audit } = input;
  const where = { clientId: projects.clientId, containerId: projects.containerId };
  const gone = () => new ApiHttpError(404, "PROJECT_NOT_FOUND", "Project not found.");
  return repo.transaction(async (tx) => {
    const [seen] = await tx.select(where).from(projects).where(eq(projects.id, projectId)).limit(1);
    if (!seen) throw gone();
    await lockRoots(tx, [seen.clientId]);
    const [project] = await tx.select(where).from(projects).where(and(eq(projects.id, projectId), isNull(projects.deletedAt))).limit(1).for("update");
    if (!project) throw gone();
    // Another client since the read above: the lock held is not that client's.
    if (project.clientId !== seen.clientId || project.containerId !== input.expectedContainerId) throw projectMoved();
    if (containerId !== null) await assertPlaceFor(tx, containerId, project.clientId);
    if (containerId !== project.containerId) {
      await tx.update(projects).set({ containerId }).where(eq(projects.id, projectId));
      await writeAudit(tx, audit, "project.placed", { type: "project", id: projectId }, { from: project.containerId, to: containerId });
    }
    return { project: { id: projectId, containerId } };
  });
}

export const containers = { create, rename, move, remove, restore, place };
