/**
 * The facts `restore` is decided on: of soft-deleted rows only, and only of the
 * ones that are items of their own. What went with a folder, or with a project,
 * is not listed or restored by itself.
 */
import {
  and,
  deliverables,
  eq,
  gt,
  inArray,
  isNull,
  projectContainers,
  projectFiles,
  projects,
  rawFolders,
  versions,
  type ScopedRepository,
} from "@repo/db";
import { DELETED_KINDS, type DeletedFacts, type DeletedKind } from "../policy-context.js";

export async function loadDeleted(repo: ScopedRepository, refs: readonly string[]): Promise<Map<string, DeletedFacts>> {
  // Only what the purge may not have touched yet; `purge_after` is set exactly when a row is deleted.
  const now = new Date();
  const found = new Map<string, DeletedFacts>();
  const ids = new Map<DeletedKind, string[]>(DELETED_KINDS.map((kind) => [kind, []]));
  for (const ref of refs) {
    const cut = ref.indexOf(":");
    ids.get(ref.slice(0, cut) as DeletedKind)?.push(ref.slice(cut + 1));
  }
  const add = (kind: DeletedKind, rows: { id: string; projectId: string | null; taskId?: string | null; deletedById: string | null }[]) => {
    for (const { id, projectId, taskId = null, deletedById } of rows) found.set(`${kind}:${id}`, { kind, projectId, taskId, deletedById });
  };
  const asked = (kind: DeletedKind) => ids.get(kind)!;

  if (asked("deliverable").length > 0) {
    add(
      "deliverable",
      await repo
        .select({ id: deliverables.id, projectId: deliverables.projectId, taskId: deliverables.taskId, deletedById: deliverables.deletedById })
        .from(deliverables)
        .where(and(inArray(deliverables.id, asked("deliverable")), gt(deliverables.purgeAfter, now))),
    );
  }
  if (asked("version").length > 0) {
    add(
      "version",
      await repo
        .select({ id: versions.id, projectId: deliverables.projectId, taskId: deliverables.taskId, deletedById: versions.deletedById })
        .from(versions)
        .innerJoin(deliverables, eq(deliverables.id, versions.deliverableId))
        .where(and(inArray(versions.id, asked("version")), gt(versions.purgeAfter, now))),
    );
  }
  if (asked("project_file").length > 0) {
    add(
      "project_file",
      await repo
        .select({ id: projectFiles.id, projectId: projectFiles.projectId, deletedById: projectFiles.deletedById })
        .from(projectFiles)
        // A file that went with its folder keeps it, and comes back with it.
        .where(and(inArray(projectFiles.id, asked("project_file")), gt(projectFiles.purgeAfter, now), isNull(projectFiles.rawFolderId))),
    );
  }
  if (asked("raw_folder").length > 0) {
    add(
      "raw_folder",
      await repo
        .select({ id: rawFolders.id, projectId: rawFolders.projectId, deletedById: rawFolders.deletedById })
        .from(rawFolders)
        // The one that was deleted is detached; those below keep their parent.
        .where(and(inArray(rawFolders.id, asked("raw_folder")), gt(rawFolders.purgeAfter, now), isNull(rawFolders.parentId))),
    );
  }
  if (asked("project_container").length > 0) {
    const rows = await repo
      .select({ id: projectContainers.id, deletedById: projectContainers.deletedById })
      .from(projectContainers)
      .where(and(inArray(projectContainers.id, asked("project_container")), gt(projectContainers.purgeAfter, now)));
    add("project_container", rows.map((row) => ({ ...row, projectId: null })));
  }
  if (asked("project").length > 0) {
    const rows = await repo
      .select({ id: projects.id, deletedById: projects.deletedById })
      .from(projects)
      .where(and(inArray(projects.id, asked("project")), gt(projects.purgeAfter, now)));
    add("project", rows.map((row) => ({ ...row, projectId: row.id })));
  }
  return found;
}
