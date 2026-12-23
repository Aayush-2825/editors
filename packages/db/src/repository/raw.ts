/**
 * Reads of Tree B, raw footage (FOLDERS-V2-AND-HIERARCHY-PLAN §7–§10).
 *
 * Membership is asked as `(x IN (…)) IS TRUE`: Postgres then hashes the list once.
 * As a plain `IN` it may become a join, and just after a large upload, when the
 * statistics know nothing of the project, one that walks the tree for every file.
 */
import { and, eq, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import type { Database } from "../client.js";
import {
  projectFiles,
  projectMemberAssignments,
  rawAssignments,
  rawFolders,
  tasks,
  users,
  workspaceMembers,
} from "../schema/tables.js";
import { inLiveProject } from "../expressions.js";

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
    folders: sql`(${rawFolders.id} IN ${below}) IS TRUE`,
    files: sql`(${projectFiles.rawFolderId} IN ${below} OR ${projectFiles.id} IN (
      SELECT ${rawAssignments.projectFileId} FROM ${rawAssignments}
       WHERE ${theirs} AND ${rawAssignments.projectFileId} IS NOT NULL)) IS TRUE`,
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

export type RawOwnerFilter = { readonly memberId: string } | { readonly userId: string } | "none";

/** Where a list stands: `folderId` null is the raw root, or the topmost items of a limited caller. */
export interface RawPlace {
  readonly projectId: string;
  readonly folderId: string | null;
  /** `visibleRawCondition` of the caller; undefined is everything. */
  readonly visible: RawCondition | undefined;
  /** Effective owner; finds the topmost items at any depth below the place. */
  readonly owner?: RawOwnerFilter | undefined;
  /** A pattern for `ILIKE`; finds names at any depth below the place. */
  readonly namePattern?: string | undefined;
}

export interface RawFolderRow {
  readonly id: string;
  readonly name: string;
  readonly rowVersion: number;
  /** Everything below, at any depth. */
  readonly folders: number;
  readonly files: number;
}

export interface RawOwnerRow {
  readonly kind: "folder" | "file";
  readonly id: string;
  /** Null for a person not named to the caller. */
  readonly person: RawPerson | null;
  readonly from: { id: string; name: string } | null;
}

export interface RawMove {
  readonly id: string;
  readonly expectedRowVersion: number;
  readonly parentId: string | null;
  /** New depth less old depth, for the folder and everything below it. */
  readonly shift: number;
}

export interface RawDeletion {
  readonly id: string;
  readonly deletionId: string;
  readonly deletedById: string | null;
  readonly deletedAt: Date;
  readonly purgeAfter: Date;
}

export interface RawPerson {
  readonly memberId: string;
  readonly name: string;
  readonly role: string;
}

export interface RawQueries {
  /** Live items among these, and whether each is `assigned` (undefined: not asked, false). */
  facts: (ids: {
    readonly folderIds: readonly string[];
    readonly fileIds: readonly string[];
    readonly assigned: RawCondition | undefined;
  }) => Promise<RawFactRow[]>;
  /** Is there a live item in the project the caller sees? */
  any: (projectId: string, visible: RawCondition | undefined) => Promise<boolean>;
  /** From the topmost folder above `folderId` that the caller sees, down to it. */
  path: (folderId: string, visible: RawCondition | undefined) => Promise<{ id: string; name: string }[]>;
  /** The folders of a list, by name. */
  folders: (place: RawPlace, limit: number) => Promise<RawFolderRow[]>;
  /** The files of a list, as a condition on `project_files` for a page of them. The caller asks for live ones, and for the name. */
  files: (place: RawPlace) => SQL;
  /**
   * Who each item belongs to: the rows of the nearest level that has any (§8). With
   * `onlyUserId` everyone else is a row without a name.
   */
  owners: (input: {
    readonly folderIds: readonly string[];
    readonly fileIds: readonly string[];
    readonly visible: RawCondition | undefined;
    readonly onlyUserId?: string | undefined;
  }) => Promise<RawOwnerRow[]>;
  /**
   * Staff who already see the project: managers, and those assigned to it or to a task
   * in it (the rule of `loadActor`). By name.
   */
  people: (input: {
    readonly projectId: string;
    readonly memberIds?: readonly string[] | undefined;
    readonly namePattern?: string | undefined;
    readonly limit: number;
  }) => Promise<RawPerson[]>;
  /** Puts the files in the folder (null: the raw root). Lock and judge them first. */
  moveFiles: (ids: readonly string[], folderId: string | null) => Promise<void>;
  /** The folder and everything below it. */
  subtree: (id: string) => Promise<{ id: string; depth: number }[]>;
  /**
   * One `UPDATE` for the whole subtree, for the parent key includes the depth and is
   * checked at the end of the statement. False when the folder is no longer at
   * `expectedRowVersion`; then nothing changes.
   */
  move: (input: RawMove) => Promise<boolean>;
  /**
   * Soft-deletes the live folder, everything below it and their files as one deletion,
   * in one statement for the folders and one for the files. The folder is detached: a
   * live tree never holds a deleted row. Says how much went with it. Call it under the
   * project's lock.
   */
  remove: (input: RawDeletion) => Promise<{ folders: number; files: number }>;
  /**
   * Brings one whole deletion back: the folder that was deleted goes under
   * `parentId`, `shift` levels down from the top, and everything that went with it
   * follows. The caller holds the project and these rows.
   */
  restore: (input: { deletionId: string; rootId: string; parentId: string | null; shift: number }) => Promise<{ folders: number; files: number }>;
}

/** The live folder and everything live below it, as `below`. */
function below(workspaceId: string, id: string): SQL {
  return sql`WITH RECURSIVE below AS (
    SELECT id, depth FROM ${rawFolders} WHERE workspace_id = ${workspaceId} AND id = ${id} AND deleted_at IS NULL
    UNION ALL
    SELECT f.id, f.depth FROM ${rawFolders} f JOIN below ON f.parent_id = below.id
     WHERE f.workspace_id = ${workspaceId} AND f.deleted_at IS NULL
  )`;
}

export function rawQueries(executor: Pick<Database, "execute">, workspaceId: string): RawQueries {
  const liveFolders = (projectId: string) =>
    and(eq(rawFolders.workspaceId, workspaceId), eq(rawFolders.projectId, projectId), isNull(rawFolders.deletedAt))!;
  const liveFiles = (projectId: string) =>
    and(eq(projectFiles.workspaceId, workspaceId), eq(projectFiles.projectId, projectId), isNull(projectFiles.deletedAt))!;

  /** An assignment row names the owner asked for. `none` is matched by the absence of rows. */
  const names = (owner: RawOwnerFilter | undefined): SQL => {
    if (owner === undefined || owner === "none") return sql`false`;
    if ("memberId" in owner) return sql`${rawAssignments.memberId} = ${owner.memberId}`;
    return sql`${rawAssignments.memberId} IN (SELECT ${workspaceMembers.id} FROM ${workspaceMembers}
      WHERE ${workspaceMembers.workspaceId} = ${workspaceId} AND ${workspaceMembers.userId} = ${owner.userId})`;
  };

  /** The items of the project with rows of their own: any, or some that match. */
  const given = (projectId: string, target: typeof rawAssignments.rawFolderId | typeof rawAssignments.projectFileId, match?: SQL): SQL =>
    sql`(SELECT ${target} FROM ${rawAssignments} WHERE ${and(
      eq(rawAssignments.workspaceId, workspaceId),
      eq(rawAssignments.projectId, projectId),
      isNotNull(target),
      match,
    )})`;

  /**
   * The live folders of the project from the root down, each with what a list asks:
   * `seen` by the caller, `below` the place, `mine`: the nearest level with rows
   * names the owner asked for, `mine_above`: so does a folder of the list above it.
   * `hit` is null for a folder with no rows of its own. One recursion over at most
   * 2,000 rows, whose own facts are read before it.
   */
  const tree = ({ projectId, folderId, visible, owner }: RawPlace): SQL => sql`
    folder (id, parent_id, seen, hit) AS MATERIALIZED (
      SELECT ${rawFolders.id}, ${rawFolders.parentId}, ${visible?.folders ?? sql`true`},
             CASE WHEN ${rawFolders.id} IN ${given(projectId, rawAssignments.rawFolderId, names(owner))} THEN true
                  WHEN ${rawFolders.id} IN ${given(projectId, rawAssignments.rawFolderId)} THEN false END
        FROM ${rawFolders} WHERE ${liveFolders(projectId)}
    ), tree (id, parent_id, seen, parent_seen, below, mine, mine_above, path) AS (
      SELECT id, parent_id, seen, false, seen AND ${folderId}::text IS NULL, coalesce(hit, ${owner === "none"}::boolean), false, '{}'::text[]
        FROM folder WHERE parent_id IS NULL
      UNION ALL
      SELECT f.id, f.parent_id, f.seen, t.seen, f.seen AND (${folderId}::text IS NULL OR t.below OR t.id = ${folderId}),
             coalesce(f.hit, t.mine), t.mine_above OR (t.below AND t.mine), t.path || t.id
        FROM folder f JOIN tree t ON f.parent_id = t.id
    )`;

  return {
    facts: async ({ folderIds, fileIds, assigned }) => {
      const parts: SQL[] = [];
      if (folderIds.length > 0) {
        parts.push(sql`SELECT 'folder' AS kind, id, project_id, created_by_id AS owner_id, ${assigned?.folders ?? sql`false`} AS assigned
          FROM ${rawFolders} WHERE ${and(eq(rawFolders.workspaceId, workspaceId), inArray(rawFolders.id, [...folderIds]), isNull(rawFolders.deletedAt), inLiveProject(rawFolders.projectId))}`);
      }
      if (fileIds.length > 0) {
        parts.push(sql`SELECT 'file' AS kind, id, project_id, uploaded_by AS owner_id, ${assigned?.files ?? sql`false`} AS assigned
          FROM ${projectFiles} WHERE ${and(eq(projectFiles.workspaceId, workspaceId), inArray(projectFiles.id, [...fileIds]), isNull(projectFiles.deletedAt), inLiveProject(projectFiles.projectId))}`);
      }
      if (parts.length === 0) return [];
      const { rows } = await executor.execute<{
        kind: "folder" | "file";
        id: string;
        project_id: string;
        owner_id: string | null;
        assigned: boolean;
      }>(sql.join(parts, sql` UNION ALL `));
      return rows.map((row) => ({
        kind: row.kind,
        id: row.id,
        projectId: row.project_id,
        ownerId: row.owner_id,
        assigned: row.assigned,
      }));
    },

    any: async (projectId, visible) => {
      const { rows } = await executor.execute<{ found: boolean }>(sql`SELECT
        EXISTS (SELECT 1 FROM ${rawFolders} WHERE ${and(liveFolders(projectId), visible?.folders)})
        OR EXISTS (SELECT 1 FROM ${projectFiles} WHERE ${and(liveFiles(projectId), visible?.files)}) AS found`);
      return rows[0]!.found;
    },

    path: async (folderId, visible) => {
      const { rows } = await executor.execute<{ id: string; name: string }>(sql`
        WITH RECURSIVE up (id) AS (
          SELECT ${folderId}::text
          UNION
          SELECT f.parent_id FROM ${rawFolders} f JOIN up ON f.id = up.id
           WHERE f.workspace_id = ${workspaceId} AND f.parent_id IS NOT NULL
        )
        SELECT id, name FROM ${rawFolders}
         WHERE ${and(eq(rawFolders.workspaceId, workspaceId), isNull(rawFolders.deletedAt), visible?.folders)}
           AND ${rawFolders.id} IN (SELECT up.id FROM up)
         ORDER BY depth`);
      return rows;
    },

    folders: async (place, limit) => {
      const { projectId, folderId, owner, namePattern } = place;
      const found =
        namePattern !== undefined
          ? sql`tree.below AND ${rawFolders.name} ILIKE ${namePattern} AND (tree.mine OR ${owner === undefined}::boolean)`
          : owner !== undefined
            ? sql`tree.below AND tree.mine AND NOT tree.mine_above`
            : folderId !== null
              ? sql`tree.parent_id = ${folderId}`
              : sql`tree.seen AND NOT tree.parent_seen`;
      const { rows } = await executor.execute<{ id: string; name: string; row_version: number; folders: number; files: number }>(sql`
        WITH RECURSIVE ${tree(place)}, filed (id, n) AS (
          SELECT ${projectFiles.rawFolderId}, count(*)::int FROM ${projectFiles}
           WHERE ${liveFiles(projectId)} AND ${projectFiles.rawFolderId} IS NOT NULL GROUP BY 1
        ), inside (id, folders, files) AS (
          SELECT above.id, count(*)::int, coalesce(sum(filed.n), 0)::int
            FROM tree CROSS JOIN unnest(tree.path) AS above (id) LEFT JOIN filed ON filed.id = tree.id GROUP BY 1
        )
        SELECT ${rawFolders.id}, ${rawFolders.name}, ${rawFolders.rowVersion},
               coalesce(inside.folders, 0) AS folders, coalesce(inside.files, 0) + coalesce(filed.n, 0) AS files
          FROM ${rawFolders} JOIN tree ON tree.id = ${rawFolders.id}
          LEFT JOIN inside ON inside.id = tree.id LEFT JOIN filed ON filed.id = tree.id
         WHERE ${eq(rawFolders.workspaceId, workspaceId)} AND ${found}
         ORDER BY lower(${rawFolders.name}) COLLATE "C", ${rawFolders.id} LIMIT ${limit}`);
      return rows.map((row) => ({ id: row.id, name: row.name, rowVersion: row.row_version, folders: row.folders, files: row.files }));
    },

    files: (place) => {
      const { projectId, folderId, visible, owner, namePattern } = place;
      if (owner === undefined && namePattern === undefined) {
        if (folderId !== null) return eq(projectFiles.rawFolderId, folderId);
        if (visible === undefined) return isNull(projectFiles.rawFolderId);
        // The topmost of a limited caller: files of their own whose folder they do not see.
        return sql`(${visible.files} AND (${projectFiles.rawFolderId} IS NULL OR ${projectFiles.rawFolderId} NOT IN (
          SELECT ${rawFolders.id} FROM ${rawFolders} WHERE ${and(liveFolders(projectId), visible.folders)})))`;
      }
      const folder = projectFiles.rawFolderId;
      const inTree = (condition: SQL) => sql`(${folder} IN (WITH RECURSIVE ${tree(place)} SELECT tree.id FROM tree WHERE ${condition})) IS TRUE`;
      const within = sql`(tree.below OR tree.id = ${folderId})`;
      if (owner === undefined) return folderId === null ? (visible?.files ?? sql`true`) : and(visible?.files, inTree(within))!;

      // Topmost, unless names are searched: not in a folder of the list that matches itself.
      const covered = sql`(tree.mine_above OR (tree.below AND tree.mine))`;
      const topmost = namePattern === undefined;
      const inherited = owner === "none" ? sql`(${folder} IS NULL OR ${inTree(sql`tree.mine`)})` : inTree(sql`tree.mine`);
      return and(
        visible?.files,
        folderId !== null ? inTree(topmost ? sql`${within} AND NOT ${covered}` : within) : topmost ? sql`NOT ${inTree(covered)}` : undefined,
        // Rows of its own decide; without any, its folder does.
        sql`CASE WHEN ${projectFiles.id} IN ${given(projectId, rawAssignments.projectFileId, names(owner))} THEN true
                 WHEN ${projectFiles.id} IN ${given(projectId, rawAssignments.projectFileId)} THEN false
                 ELSE ${inherited} END`,
      )!;
    },

    owners: async ({ folderIds, fileIds, visible, onlyUserId }) => {
      if (folderIds.length + fileIds.length === 0) return [];
      const rowsOf = (condition: SQL) =>
        sql`SELECT 1 FROM ${rawAssignments} WHERE ${rawAssignments.workspaceId} = ${workspaceId} AND ${condition}`;
      const named = onlyUserId === undefined ? sql`true` : sql`u.id = ${onlyUserId}`;
      const { rows } = await executor.execute<{
        kind: "folder" | "file";
        item: string;
        member_id: string | null;
        member_name: string | null;
        member_role: string | null;
        from_id: string | null;
        from_name: string | null;
      }>(sql`
        WITH RECURSIVE up (kind, item, at, step) AS (
          SELECT 'folder', ${rawFolders.id}, ${rawFolders.id}, 0 FROM ${rawFolders}
           WHERE ${and(eq(rawFolders.workspaceId, workspaceId), inArray(rawFolders.id, [...folderIds]))}
          UNION ALL
          SELECT 'file', ${projectFiles.id}, ${projectFiles.rawFolderId}, 1 FROM ${projectFiles}
           WHERE ${and(eq(projectFiles.workspaceId, workspaceId), inArray(projectFiles.id, [...fileIds]))}
             AND ${projectFiles.rawFolderId} IS NOT NULL
             AND NOT EXISTS (${rowsOf(sql`${rawAssignments.projectFileId} = ${projectFiles.id}`)})
          UNION ALL
          SELECT up.kind, up.item, f.parent_id, up.step + 1 FROM up
            JOIN ${rawFolders} f ON f.workspace_id = ${workspaceId} AND f.id = up.at
           WHERE f.parent_id IS NOT NULL AND NOT EXISTS (${rowsOf(sql`${rawAssignments.rawFolderId} = up.at`)})
        ), giver (kind, item, source, member_id) AS (
          SELECT up.kind, up.item, CASE WHEN up.step > 0 THEN up.at END, r.member_id
            FROM up JOIN ${rawAssignments} r ON r.workspace_id = ${workspaceId} AND r.raw_folder_id = up.at
          UNION ALL
          SELECT 'file', ${rawAssignments.projectFileId}, NULL, ${rawAssignments.memberId} FROM ${rawAssignments}
           WHERE ${and(eq(rawAssignments.workspaceId, workspaceId), inArray(rawAssignments.projectFileId, [...fileIds]))}
        ), source (id, name) AS (
          SELECT ${rawFolders.id}, ${rawFolders.name} FROM ${rawFolders}
           WHERE ${and(eq(rawFolders.workspaceId, workspaceId), visible?.folders)}
             AND ${rawFolders.id} IN (SELECT giver.source FROM giver)
        )
        SELECT giver.kind, giver.item, CASE WHEN ${named} THEN m.id END AS member_id, CASE WHEN ${named} THEN u.name END AS member_name,
               CASE WHEN ${named} THEN m.role END AS member_role, source.id AS from_id, source.name AS from_name
          FROM giver
          JOIN ${workspaceMembers} m ON m.workspace_id = ${workspaceId} AND m.id = giver.member_id
          JOIN ${users} u ON u.id = m.user_id
          LEFT JOIN source ON source.id = giver.source
         ORDER BY lower(u.name) COLLATE "C", m.id`);
      return rows.map((row) => ({
        kind: row.kind,
        id: row.item,
        person: row.member_id === null ? null : { memberId: row.member_id, name: row.member_name!, role: row.member_role! },
        from: row.from_id === null ? null : { id: row.from_id, name: row.from_name! },
      }));
    },

    people: async ({ projectId, memberIds, namePattern, limit }) => {
      const { rows } = await executor.execute<{ id: string; name: string; role: string }>(sql`
        SELECT ${workspaceMembers.id}, ${users.name}, ${workspaceMembers.role}
          FROM ${workspaceMembers} JOIN ${users} ON ${users.id} = ${workspaceMembers.userId}
         WHERE ${and(
           eq(workspaceMembers.workspaceId, workspaceId),
           memberIds && inArray(workspaceMembers.id, [...memberIds]),
           namePattern === undefined ? undefined : sql`${users.name} ILIKE ${namePattern}`,
         )}
           AND (${workspaceMembers.role} IN ('agency_owner', 'project_manager')
             OR (${workspaceMembers.role} IN ('editor', 'scriptwriter') AND (
               EXISTS (SELECT 1 FROM ${projectMemberAssignments} WHERE ${and(
                 eq(projectMemberAssignments.workspaceId, workspaceId),
                 eq(projectMemberAssignments.projectId, projectId),
                 eq(projectMemberAssignments.memberId, workspaceMembers.id),
               )})
               OR EXISTS (SELECT 1 FROM ${tasks} WHERE ${and(
                 eq(tasks.workspaceId, workspaceId),
                 eq(tasks.projectId, projectId),
                 eq(tasks.assigneeId, workspaceMembers.userId),
               )}))))
         ORDER BY lower(${users.name}) COLLATE "C", ${workspaceMembers.id} LIMIT ${limit}`);
      return rows.map((row) => ({ memberId: row.id, name: row.name, role: row.role }));
    },

    moveFiles: async (ids, folderId) => {
      if (ids.length === 0) return;
      await executor.execute(sql`
        UPDATE ${projectFiles} AS file SET raw_folder_id = ${folderId}::text,
          row_version = file.row_version + 1, event_seq = file.event_seq + 1, updated_at = now()
         WHERE file.workspace_id = ${workspaceId} AND file.deleted_at IS NULL
           AND file.id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`);
    },

    subtree: async (id) => {
      const { rows } = await executor.execute<{ id: string; depth: number }>(sql`${below(workspaceId, id)} SELECT id, depth FROM below ORDER BY depth, id`);
      return rows;
    },

    move: async ({ id, expectedRowVersion, parentId, shift }) => {
      const { rows } = await executor.execute(sql`
        ${below(workspaceId, id)}
        UPDATE ${rawFolders} AS f SET
          depth = f.depth + ${shift}::int,
          parent_id = CASE WHEN f.id = ${id} THEN ${parentId}::text ELSE f.parent_id END,
          row_version = f.row_version + (f.id = ${id})::int,
          event_seq = f.event_seq + (f.id = ${id})::int,
          updated_at = CASE WHEN f.id = ${id} THEN now() ELSE f.updated_at END
         WHERE f.workspace_id = ${workspaceId} AND f.id IN (SELECT below.id FROM below)
           AND EXISTS (SELECT 1 FROM ${rawFolders} top WHERE top.workspace_id = ${workspaceId}
                          AND top.id = ${id} AND top.row_version = ${expectedRowVersion} AND top.deleted_at IS NULL)
        RETURNING f.id`);
      return rows.length > 0;
    },

    remove: async ({ id, deletionId, deletedById, deletedAt, purgeAfter }) => {
      const [at, purge] = [deletedAt.toISOString(), purgeAfter.toISOString()];
      const deletion = sql`deleted_at = ${at}::timestamptz, deleted_by_id = ${deletedById}::text, purge_after = ${purge}::timestamptz,
        deletion_id = ${deletionId}`;
      const folders = await executor.execute(sql`
        ${below(workspaceId, id)}
        UPDATE ${rawFolders} AS f SET ${deletion},
          depth = f.depth - (SELECT below.depth FROM below WHERE below.id = ${id}) + 1,
          parent_id = CASE WHEN f.id = ${id} THEN NULL ELSE f.parent_id END,
          deleted_from_id = CASE WHEN f.id = ${id} THEN f.parent_id END,
          row_version = f.row_version + 1, event_seq = f.event_seq + 1, updated_at = ${at}::timestamptz
         WHERE f.workspace_id = ${workspaceId} AND f.id IN (SELECT below.id FROM below)`);
      const files = await executor.execute(sql`
        UPDATE ${projectFiles} AS file SET ${deletion},
          row_version = file.row_version + 1, event_seq = file.event_seq + 1, updated_at = ${at}::timestamptz
         WHERE file.workspace_id = ${workspaceId} AND file.deleted_at IS NULL
           AND file.raw_folder_id IN (SELECT ${rawFolders.id} FROM ${rawFolders}
                WHERE ${rawFolders.workspaceId} = ${workspaceId} AND ${rawFolders.deletionId} = ${deletionId})`);
      return { folders: Math.max(0, (folders.rowCount ?? 0) - 1), files: files.rowCount ?? 0 };
    },

    restore: async ({ deletionId, rootId, parentId, shift }) => {
      const live = sql`deleted_at = NULL, deleted_by_id = NULL, purge_after = NULL, deletion_id = NULL, deleted_from_id = NULL, updated_at = now()`;
      const folders = await executor.execute(sql`
        UPDATE ${rawFolders} AS f SET ${live},
          depth = f.depth + ${shift}::int,
          parent_id = CASE WHEN f.id = ${rootId} THEN ${parentId}::text ELSE f.parent_id END,
          row_version = f.row_version + 1, event_seq = f.event_seq + 1
         WHERE f.workspace_id = ${workspaceId} AND f.deletion_id = ${deletionId}`);
      const files = await executor.execute(sql`
        UPDATE ${projectFiles} AS file SET ${live},
          row_version = file.row_version + 1, event_seq = file.event_seq + 1
         WHERE file.workspace_id = ${workspaceId} AND file.deletion_id = ${deletionId}`);
      return { folders: Math.max(0, (folders.rowCount ?? 0) - 1), files: files.rowCount ?? 0 };
    },
  };
}
