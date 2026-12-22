/**
 * Changes to Tree B, the raw footage of a project (FOLDERS-V2-AND-HIERARCHY-PLAN §7,
 * §10). The project's row is the root lock: a change of folders holds it FOR NO KEY
 * UPDATE, so what is judged below the lock (parent, depth, counts) cannot change
 * before the commit.
 *
 * Lock order: project → folders → files → assignments.
 */
import {
  and,
  auditLogs,
  count,
  eq,
  generateId,
  isNull,
  projects,
  rawFolders,
  type ScopedRepository,
} from "@repo/db";
import { RAW_FOLDER_LIMITS } from "@repo/shared";
import { ApiHttpError, isUniqueViolation } from "../lib/errors.js";
import type { Complete } from "../lib/idempotency.js";
import { AuthzDeniedError } from "../middleware/authz.js";
import { assertFresh, versioned, type AuditSource } from "./support.js";

type FolderRow = typeof rawFolders.$inferSelect;

const PURGE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

/** The same answer as for an item that never was. */
const itemGone = () => new AuthzDeniedError({ allow: false, status: 404, reason: "not_found" });
const depthLimit = () => new ApiHttpError(422, "RAW_FOLDER_DEPTH_LIMIT", "Folders can go eight levels deep.");

const toFolderWire = (row: FolderRow) => ({ id: row.id, parentId: row.parentId, name: row.name, rowVersion: row.rowVersion });

async function lockProject(tx: ScopedRepository, projectId: string, strength: "no key update" | "share"): Promise<void> {
  const [row] = await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).for(strength);
  if (!row) throw itemGone();
}

/** The live folder of this project, read under the project's lock. */
async function liveFolder(tx: ScopedRepository, projectId: string, id: string): Promise<FolderRow> {
  const [row] = await tx
    .select()
    .from(rawFolders)
    .where(and(eq(rawFolders.id, id), eq(rawFolders.projectId, projectId), isNull(rawFolders.deletedAt)))
    .limit(1);
  if (!row) throw itemGone();
  return row;
}

/** Room for one more in this folder and, for a new one, in this project. */
async function assertRoom(tx: ScopedRepository, at: { projectId: string; parentId: string | null; isNew: boolean }) {
  const rows = await tx
    .select({ parentId: rawFolders.parentId, total: count() })
    .from(rawFolders)
    .where(and(eq(rawFolders.projectId, at.projectId), isNull(rawFolders.deletedAt)))
    .groupBy(rawFolders.parentId);
  const here = rows.find((row) => row.parentId === at.parentId)?.total ?? 0;
  const all = rows.reduce((sum, row) => sum + row.total, 0);
  if (here >= RAW_FOLDER_LIMITS.perParent || (at.isNew && all >= RAW_FOLDER_LIMITS.perProject)) {
    throw new ApiHttpError(409, "RAW_FOLDER_LIMIT", "This project has the most folders it can have.");
  }
}

/** One live name per folder, whatever its case: the index decides, not a read before it. */
async function uniqueName<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!isUniqueViolation(error, ["raw_folders_live_name_uidx"])) throw error;
    throw new ApiHttpError(409, "RAW_FOLDER_NAME_TAKEN", "A folder with this name is already here.");
  }
}

const auditRow = (
  source: AuditSource,
  action: string,
  target: { type: "raw_folder" | "project_file"; id: string },
  metadata: Record<string, unknown>,
) => ({ ...source, id: generateId(), action, targetType: target.type, targetId: target.id, metadata });

const writeAudit = (tx: ScopedRepository, ...entry: Parameters<typeof auditRow>) => tx.insert(auditLogs).values(auditRow(...entry));

async function createFolder(
  repo: ScopedRepository,
  input: { projectId: string; parentId: string | null; name: string; audit: AuditSource },
  complete: Complete,
) {
  const { projectId, parentId, name, audit } = input;
  return uniqueName(() =>
    repo.transaction(async (tx) => {
      await lockProject(tx, projectId, "no key update");
      const parent = parentId === null ? null : await liveFolder(tx, projectId, parentId);
      const depth = (parent?.depth ?? 0) + 1;
      if (depth > RAW_FOLDER_LIMITS.depth) throw depthLimit();
      await assertRoom(tx, { projectId, parentId, isNew: true });
      const [row] = await tx
        .insert(rawFolders)
        .values({ id: generateId(), projectId, parentId, depth, name, createdById: audit.actorUserId })
        .returning();
      await writeAudit(tx, audit, "raw_folder.created", { type: "raw_folder", id: row!.id }, { name, projectId, parentId });
      const body = { folder: toFolderWire(row!) };
      await complete(tx, body);
      return body;
    }),
  );
}

interface FolderChange {
  readonly projectId: string;
  readonly folderId: string;
  readonly expectedRowVersion: number;
  readonly audit: AuditSource;
}

/** The folder under its project's lock, still as the caller saw it. */
async function lockedFolder(tx: ScopedRepository, input: FolderChange): Promise<FolderRow> {
  await lockProject(tx, input.projectId, "no key update");
  const row = await liveFolder(tx, input.projectId, input.folderId);
  assertFresh("raw_folder", row, input.expectedRowVersion, toFolderWire);
  return row;
}

async function renameFolder(repo: ScopedRepository, input: FolderChange & { name: string }) {
  const { name, projectId } = input;
  return uniqueName(() =>
    repo.transaction(async (tx) => {
      const row = await lockedFolder(tx, input);
      if (row.name === name) return { folder: toFolderWire(row) };
      const updated = await versioned("raw_folder", toFolderWire, itemGone, () =>
        tx.updateVersioned(rawFolders, { id: row.id, expectedRowVersion: row.rowVersion, set: { name, updatedAt: new Date() } }),
      );
      await writeAudit(tx, input.audit, "raw_folder.renamed", { type: "raw_folder", id: row.id }, { projectId, from: row.name, to: name });
      return { folder: toFolderWire(updated) };
    }),
  );
}

async function moveFolder(repo: ScopedRepository, input: FolderChange & { parentId: string | null }) {
  const { parentId, projectId } = input;
  return uniqueName(() =>
    repo.transaction(async (tx) => {
      const row = await lockedFolder(tx, input);
      const target = parentId === null ? null : await liveFolder(tx, projectId, parentId);
      if (parentId === row.parentId) return { folder: toFolderWire(row) };

      const subtree = await tx.raw.subtree(row.id);
      if (subtree.some((node) => node.id === parentId)) {
        throw new ApiHttpError(422, "RAW_MOVE_INVALID", "A folder cannot move into itself.");
      }
      const shift = (target?.depth ?? 0) + 1 - row.depth;
      if (Math.max(...subtree.map((node) => node.depth)) + shift > RAW_FOLDER_LIMITS.depth) throw depthLimit();
      await assertRoom(tx, { projectId, parentId, isNew: false });

      await tx.raw.move({ id: row.id, expectedRowVersion: row.rowVersion, parentId, shift });
      await writeAudit(tx, input.audit, "raw_folder.moved", { type: "raw_folder", id: row.id }, { projectId, from: row.parentId, to: parentId });
      return { folder: toFolderWire(await liveFolder(tx, projectId, row.id)) };
    }),
  );
}

const deletionOf = (audit: AuditSource) => {
  const deletedAt = new Date();
  return {
    deletionId: generateId(),
    deletedById: audit.actorUserId,
    deletedAt,
    purgeAfter: new Date(deletedAt.getTime() + PURGE_AFTER_MS),
  };
};

/** With everything below it, as one deletion. Assignments stay, for a restore. */
async function removeFolder(repo: ScopedRepository, input: FolderChange) {
  return repo.transaction(async (tx) => {
    const row = await lockedFolder(tx, input);
    const deletion = deletionOf(input.audit);
    const counts = await tx.raw.remove({ id: row.id, ...deletion });
    await writeAudit(
      tx,
      input.audit,
      "raw_folder.deleted",
      { type: "raw_folder", id: row.id },
      { name: row.name, projectId: input.projectId, parentId: row.parentId, deletionId: deletion.deletionId, ...counts },
    );
    return { deleted: true, folderId: row.id, counts };
  });
}

export const raw = { createFolder, renameFolder, moveFolder, removeFolder };
