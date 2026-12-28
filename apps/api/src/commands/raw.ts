/**
 * Changes to Tree B, the raw footage of a project (FOLDERS-V2-AND-HIERARCHY-PLAN §7,
 * §10). The project's row is the root lock: a change of folders holds it FOR NO KEY
 * UPDATE, so what is judged below the lock (parent, depth, counts) cannot change
 * before the commit. A change of files or assignments holds it FOR SHARE: they do not
 * wait for each other, and no folder goes away under them.
 *
 * Lock order: members → project → folders → files → assignments.
 */
import { appendEvent, eventActorOf } from "@repo/commands";
import {
  and,
  auditLogs,
  count,
  eq,
  generateId,
  inArray,
  isNotNull,
  isNull,
  or,
  projectFiles,
  projects,
  rawAssignments,
  rawFolders,
  workspaceMembers,
  type ScopedRepository,
} from "@repo/db";
import { RAW_FOLDER_LIMITS } from "@repo/shared";
import { ApiHttpError, isUniqueViolation } from "../lib/errors.js";
import type { Complete } from "../lib/idempotency.js";
import { AuthzDeniedError } from "../middleware/authz.js";
import { assertFresh, NOT_DELETED, pastPurge, restoreConflict, versioned, type AuditSource } from "./support.js";

type FolderRow = typeof rawFolders.$inferSelect;
type FileRow = typeof projectFiles.$inferSelect;
export type RawTarget = { readonly kind: "folder" | "file"; readonly id: string };

const PURGE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

/** The same answer as for an item that never was. */
const itemGone = () => new AuthzDeniedError({ allow: false, status: 404, reason: "not_found" });
const depthLimit = () => new ApiHttpError(422, "RAW_FOLDER_DEPTH_LIMIT", "Folders can go eight levels deep.");

const toFolderWire = (row: FolderRow) => ({ id: row.id, parentId: row.parentId, name: row.name, rowVersion: row.rowVersion });

const toFileWire = (row: FileRow) => ({ id: row.id, folderId: row.rawFolderId, name: row.name, rowVersion: row.rowVersion });

async function lockProject(tx: ScopedRepository, projectId: string, strength: "no key update" | "share"): Promise<void> {
  const [row] = await tx.select({ deletedAt: projects.deletedAt }).from(projects).where(eq(projects.id, projectId)).for(strength);
  if (!row || row.deletedAt !== null) throw itemGone();
}

/** As `lockProject`, for an item that wants to come back into it. */
async function lockProjectToRestore(tx: ScopedRepository, projectId: string, strength: "no key update" | "share"): Promise<void> {
  const [row] = await tx.select({ deletedAt: projects.deletedAt }).from(projects).where(eq(projects.id, projectId)).for(strength);
  if (!row) throw itemGone();
  if (row.deletedAt !== null) throw restoreConflict("This item cannot be restored: its project was removed.");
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
  target: { type: "raw_folder" | "project_file" | "project"; id: string },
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

interface FileChange {
  readonly projectId: string;
  readonly fileId: string;
  readonly expectedRowVersion: number;
  readonly audit: AuditSource;
}

/** The live files of this project, locked to the commit in ascending id; all of them or a 404. */
async function lockedFiles(tx: ScopedRepository, projectId: string, ids: readonly string[]): Promise<Map<string, FileRow>> {
  const rows = await tx
    .select()
    .from(projectFiles)
    .where(and(inArray(projectFiles.id, [...ids]), eq(projectFiles.projectId, projectId), isNull(projectFiles.deletedAt)))
    .orderBy(projectFiles.id)
    .for("update");
  if (rows.length < ids.length) throw itemGone();
  return new Map(rows.map((row) => [row.id, row]));
}

const updateFile = (tx: ScopedRepository, row: FileRow, set: Partial<typeof projectFiles.$inferInsert>) =>
  versioned("project_file", toFileWire, itemGone, () =>
    tx.updateVersioned(projectFiles, { id: row.id, expectedRowVersion: row.rowVersion, set: { ...set, updatedAt: new Date() } }),
  );

/** Holds the file alone: a name depends on nothing else. */
async function renameFile(repo: ScopedRepository, input: FileChange & { name: string }) {
  const { projectId, fileId, name } = input;
  return repo.transaction(async (tx) => {
    const row = (await lockedFiles(tx, projectId, [fileId])).get(fileId)!;
    assertFresh("project_file", row, input.expectedRowVersion, toFileWire);
    if (row.name === name) return { file: toFileWire(row) };
    const updated = await updateFile(tx, row, { name });
    await writeAudit(tx, input.audit, "project_file.renamed", { type: "project_file", id: row.id }, { projectId, from: row.name, to: name });
    return { file: toFileWire(updated) };
  });
}

/** All of them or none. */
async function moveFiles(
  repo: ScopedRepository,
  input: {
    projectId: string;
    files: readonly { id: string; expectedRowVersion: number }[];
    folderId: string | null;
    audit: AuditSource;
  },
) {
  const { projectId, files, folderId, audit } = input;
  return repo.transaction(async (tx) => {
    await lockProject(tx, projectId, "share");
    if (folderId !== null) await liveFolder(tx, projectId, folderId);
    const rows = await lockedFiles(tx, projectId, files.map((file) => file.id));
    for (const file of files) assertFresh("project_file", rows.get(file.id)!, file.expectedRowVersion, toFileWire);

    const moving = [...rows.values()].filter((row) => row.rawFolderId !== folderId);
    if (moving.length > 0) {
      await tx.raw.moveFiles(moving.map((row) => row.id), folderId);
      await tx.insert(auditLogs).values(
        moving.map((row) =>
          auditRow(audit, "project_file.moved", { type: "project_file", id: row.id }, { projectId, from: row.rawFolderId, to: folderId }),
        ),
      );
    }
    return {
      files: files.map(({ id }) => {
        const row = rows.get(id)!;
        const moved = row.rawFolderId !== folderId;
        return toFileWire(moved ? { ...row, rawFolderId: folderId, rowVersion: row.rowVersion + 1 } : row);
      }),
    };
  });
}

/** Detached like a folder, so that the folder can be purged without it. */
async function removeFile(repo: ScopedRepository, input: FileChange) {
  const { projectId, fileId } = input;
  return repo.transaction(async (tx) => {
    await lockProject(tx, projectId, "share");
    const row = (await lockedFiles(tx, projectId, [fileId])).get(fileId)!;
    assertFresh("project_file", row, input.expectedRowVersion, toFileWire);
    const deletion = deletionOf(input.audit);
    await updateFile(tx, row, { ...deletion, rawFolderId: null, deletedFromId: row.rawFolderId });
    await writeAudit(
      tx,
      input.audit,
      "project_file.deleted",
      { type: "project_file", id: row.id },
      { projectId, name: row.name, folderId: row.rawFolderId, deletionId: deletion.deletionId },
    );
    return { deleted: true, fileId: row.id };
  });
}

/**
 * Back into the folder it was deleted from while that one is live, else into the
 * project itself. A file that went with its folder comes back with the folder.
 */
async function restoreFile(repo: ScopedRepository, input: { projectId: string; fileId: string; audit: AuditSource }) {
  const { projectId, fileId } = input;
  return repo.transaction(async (tx) => {
    await lockProjectToRestore(tx, projectId, "share");
    const [row] = await tx
      .select()
      .from(projectFiles)
      .where(and(eq(projectFiles.id, fileId), eq(projectFiles.projectId, projectId), isNotNull(projectFiles.deletedAt), isNull(projectFiles.rawFolderId)))
      .for("update");
    if (!row || pastPurge(row.purgeAfter)) throw itemGone();
    // A folder delete holds the project against the share lock above, so this stays true.
    const [folder] =
      row.deletedFromId === null
        ? []
        : await tx
            .select({ id: rawFolders.id })
            .from(rawFolders)
            .where(and(eq(rawFolders.id, row.deletedFromId), eq(rawFolders.projectId, projectId), isNull(rawFolders.deletedAt)));
    await updateFile(tx, row, { ...NOT_DELETED, deletionId: null, deletedFromId: null, rawFolderId: folder?.id ?? null });
    await writeAudit(tx, input.audit, "project_file.restored", { type: "project_file", id: row.id }, { projectId, name: row.name, folderId: folder?.id ?? null });
    return { restored: true, fileId: row.id };
  });
}

/**
 * The whole deletion: the folder, what was below it and their files. It goes back
 * where it hung while that place is live and has room for it, else under the
 * project; a name taken there too refuses the restore.
 */
async function restoreFolder(repo: ScopedRepository, input: { projectId: string; folderId: string; audit: AuditSource }) {
  const { projectId, folderId } = input;
  return uniqueName(() =>
    repo.transaction(async (tx) => {
      await lockProjectToRestore(tx, projectId, "no key update");
      const [root] = await tx
        .select()
        .from(rawFolders)
        .where(and(eq(rawFolders.id, folderId), eq(rawFolders.projectId, projectId), isNotNull(rawFolders.deletedAt), isNull(rawFolders.parentId)));
      if (!root) throw itemGone();
      const deletionId = root.deletionId!;
      const gone = await tx
        .select({ depth: rawFolders.depth, purgeAfter: rawFolders.purgeAfter })
        .from(rawFolders)
        .where(eq(rawFolders.deletionId, deletionId))
        .orderBy(rawFolders.id)
        .for("update");
      await tx.select({ id: projectFiles.id }).from(projectFiles).where(eq(projectFiles.deletionId, deletionId)).orderBy(projectFiles.id).for("update");
      // Read again here: `root` was read before the lock. None left means the purge took them.
      if (gone.length === 0 || gone.some((row) => pastPurge(row.purgeAfter))) throw itemGone();

      const live = await tx
        .select({ id: rawFolders.id, parentId: rawFolders.parentId, depth: rawFolders.depth, name: rawFolders.name })
        .from(rawFolders)
        .where(and(eq(rawFolders.projectId, projectId), isNull(rawFolders.deletedAt)));
      if (live.length + gone.length > RAW_FOLDER_LIMITS.perProject) {
        throw restoreConflict("This folder cannot be restored: the project has too many folders.");
      }
      const height = Math.max(...gone.map((row) => row.depth));
      const siblings = (parentId: string | null) => live.filter((row) => row.parentId === parentId);
      const taken = (parentId: string | null) => siblings(parentId).some((row) => row.name.toLowerCase() === root.name.toLowerCase());
      const fits = (parentId: string | null) => !taken(parentId) && siblings(parentId).length < RAW_FOLDER_LIMITS.perParent;
      const former = live.find((row) => row.id === root.deletedFromId);
      const target = former && former.depth + height <= RAW_FOLDER_LIMITS.depth && fits(former.id) ? former : null;
      if (!target && !fits(null)) {
        throw restoreConflict("This folder cannot be restored: a folder of that name is in its place.");
      }

      const counts = await tx.raw.restore({ deletionId, rootId: root.id, parentId: target?.id ?? null, shift: target?.depth ?? 0 });
      await writeAudit(
        tx,
        input.audit,
        "raw_folder.restored",
        { type: "raw_folder", id: root.id },
        { name: root.name, projectId, parentId: target?.id ?? null, deletionId, ...counts },
      );
      return { restored: true, folderId: root.id, counts };
    }),
  );
}

/**
 * Says whose these items are (§8). The people must already see the project: this is
 * no way into it. Their rows are held, so nobody assigned here is being removed.
 */
async function assign(
  repo: ScopedRepository,
  input: { projectId: string; targets: readonly RawTarget[]; add: readonly string[]; remove: readonly string[]; audit: AuditSource },
): Promise<void> {
  const { projectId, targets, add, remove, audit } = input;
  const idsOf = (kind: RawTarget["kind"]) => targets.filter((target) => target.kind === kind).map((target) => target.id);
  const [folderIds, fileIds] = [idsOf("folder"), idsOf("file")];
  await repo.transaction(async (tx) => {
    if (add.length > 0) {
      await tx
        .select({ id: workspaceMembers.id })
        .from(workspaceMembers)
        .where(inArray(workspaceMembers.id, [...add]))
        .orderBy(workspaceMembers.id)
        .for("share");
    }
    await lockProject(tx, projectId, "share");
    if (add.length > 0) {
      const people = await tx.raw.people({ projectId, memberIds: add, limit: add.length });
      if (people.length < add.length) {
        throw new ApiHttpError(422, "ASSIGNEE_NOT_IN_PROJECT", "Add this person to the project first.");
      }
    }
    // Stronger than FOR SHARE, so that two changes of one item take turns: one that adds
    // whom the other removes would else wait for it while it is waited for.
    const folders = await tx
      .select({ id: rawFolders.id })
      .from(rawFolders)
      .where(and(inArray(rawFolders.id, folderIds), eq(rawFolders.projectId, projectId), isNull(rawFolders.deletedAt)))
      .orderBy(rawFolders.id)
      .for("no key update");
    const files = await tx
      .select({ id: projectFiles.id })
      .from(projectFiles)
      .where(and(inArray(projectFiles.id, fileIds), eq(projectFiles.projectId, projectId), isNull(projectFiles.deletedAt)))
      .orderBy(projectFiles.id)
      .for("no key update");
    if (folders.length + files.length < targets.length) throw itemGone();

    const changed = { memberId: rawAssignments.memberId, folderId: rawAssignments.rawFolderId, fileId: rawAssignments.projectFileId };
    const log = async (action: string, rows: { memberId: string; folderId: string | null; fileId: string | null }[]) => {
      if (rows.length === 0) return;
      await tx.insert(auditLogs).values(
        rows.map(({ memberId, folderId, fileId }) =>
          auditRow(
            audit,
            action,
            folderId !== null ? { type: "raw_folder", id: folderId } : { type: "project_file", id: fileId! },
            { projectId, memberId },
          ),
        ),
      );
    };
    if (remove.length > 0) {
      const gone = await tx
        .delete(rawAssignments)
        .where(
          and(
            eq(rawAssignments.projectId, projectId),
            inArray(rawAssignments.memberId, [...remove]),
            or(inArray(rawAssignments.rawFolderId, folderIds), inArray(rawAssignments.projectFileId, fileIds)),
          ),
        )
        .returning(changed);
      await log("raw.unassigned", gone);
    }
    if (add.length > 0) {
      const added = await tx
        .insert(rawAssignments)
        .values(
          targets.flatMap(({ kind, id }) =>
            add.map((memberId) => ({
              id: generateId(),
              projectId,
              memberId,
              assignedById: audit.actorUserId,
              ...(kind === "folder" ? { rawFolderId: id } : { projectFileId: id }),
            })),
          ),
        )
        .onConflictDoNothing()
        .returning(changed);
      await log("raw.assigned", added);
      for (const memberId of [...new Set(added.map((row) => row.memberId))].sort()) {
        const given = added.filter((row) => row.memberId === memberId);
        await appendEvent(tx, {
          type: "raw.assigned",
          aggregate: { id: projectId, seq: 0 },
          actor: eventActorOf(audit),
          payload: {
            projectId,
            memberId,
            folderIds: given.flatMap((row) => row.folderId ?? []).sort(),
            fileIds: given.flatMap((row) => row.fileId ?? []).sort(),
          },
        });
      }
    }
  });
}

/**
 * One row for a batch of download links: how many were handed out. Not to which files
 * by name, and never a link. Whether they were fetched is not known here.
 */
async function auditLinks(repo: ScopedRepository, input: { projectId: string; count: number; audit: AuditSource }) {
  const { projectId, count: links, audit } = input;
  await writeAudit(repo, audit, "project_file.download_authorized", { type: "project", id: projectId }, { projectId, count: links });
}

export const raw = { auditLinks, createFolder, renameFolder, moveFolder, removeFolder, renameFile, moveFiles, removeFile, restoreFile, restoreFolder, assign };
