/**
 * Reads of Tree B, raw footage (FOLDERS-V2-AND-HIERARCHY-PLAN §7–§10).
 */
import { and, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { Database } from "../client.js";
import { projectFiles, rawAssignments, rawFolders, workspaceMembers } from "../schema/tables.js";

/** The same question asked of the outer `raw_folders` row and of the outer `project_files` row. */
export interface RawCondition {
  readonly folders: SQL;
  readonly files: SQL;
}

/**
 * The outer row is assigned to this person, or lies below a folder that is
 * (§8 "Access"). Says nothing about the project: the caller asks for that too.
 */
export function assignedRaw(workspaceId: string, userId: string): RawCondition {
  const theirs = sql`${rawAssignments.workspaceId} = ${workspaceId} AND ${rawAssignments.memberId} IN (
    SELECT ${workspaceMembers.id} FROM ${workspaceMembers}
     WHERE ${workspaceMembers.workspaceId} = ${workspaceId} AND ${workspaceMembers.userId} = ${userId})`;
  // One recursion, downwards. `coalesce(parent_id, '')` is the indexed form.
  const below = sql`(WITH RECURSIVE below (project_id, id) AS (
    SELECT ${rawAssignments.projectId}, ${rawAssignments.rawFolderId} FROM ${rawAssignments}
     WHERE ${theirs} AND ${rawAssignments.rawFolderId} IS NOT NULL
    UNION
    SELECT f.project_id, f.id FROM ${rawFolders} f
      JOIN below ON f.project_id = below.project_id AND coalesce(f.parent_id, '') = below.id
     WHERE f.workspace_id = ${workspaceId} AND f.deleted_at IS NULL
  ) SELECT below.id FROM below)`;
  return {
    folders: sql`${rawFolders.id} IN ${below}`,
    files: sql`(${projectFiles.rawFolderId} IN ${below} OR ${projectFiles.id} IN (
      SELECT ${rawAssignments.projectFileId} FROM ${rawAssignments}
       WHERE ${theirs} AND ${rawAssignments.projectFileId} IS NOT NULL))`,
  };
}

export interface RawFactRow {
  readonly kind: "folder" | "file";
  readonly id: string;
  readonly projectId: string;
  /** Who created the folder or uploaded the file. */
  readonly ownerId: string | null;
  readonly assigned: boolean;
}

export interface RawQueries {
  /** Live items among these, and whether each is `assigned` (undefined: not asked, false). */
  facts: (ids: {
    readonly folderIds: readonly string[];
    readonly fileIds: readonly string[];
    readonly assigned: RawCondition | undefined;
  }) => Promise<RawFactRow[]>;
}

export function rawQueries(executor: Pick<Database, "execute">, workspaceId: string): RawQueries {
  return {
    facts: async ({ folderIds, fileIds, assigned }) => {
      const parts: SQL[] = [];
      if (folderIds.length > 0) {
        parts.push(sql`SELECT 'folder' AS kind, id, project_id, created_by_id AS owner_id, ${assigned?.folders ?? sql`false`} AS assigned
          FROM ${rawFolders} WHERE ${and(eq(rawFolders.workspaceId, workspaceId), inArray(rawFolders.id, [...folderIds]), isNull(rawFolders.deletedAt))}`);
      }
      if (fileIds.length > 0) {
        parts.push(sql`SELECT 'file' AS kind, id, project_id, uploaded_by AS owner_id, ${assigned?.files ?? sql`false`} AS assigned
          FROM ${projectFiles} WHERE ${and(eq(projectFiles.workspaceId, workspaceId), inArray(projectFiles.id, [...fileIds]), isNull(projectFiles.deletedAt))}`);
      }
      if (parts.length === 0) return [];
      const { rows } = await executor.execute<{
        kind: "folder" | "file";
        id: string;
        project_id: string;
        owner_id: string | null;
        assigned: boolean | null;
      }>(sql.join(parts, sql` UNION ALL `));
      return rows.map((row) => ({
        kind: row.kind,
        id: row.id,
        projectId: row.project_id,
        ownerId: row.owner_id,
        // A file at the raw root has no folder: `null IN (…)` is null, not false.
        assigned: row.assigned === true,
      }));
    },
  };
}
