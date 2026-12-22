/**
 * Reads and the one move of Tree A (FOLDERS-V2-AND-HIERARCHY-PLAN §2–§4).
 *
 * What a caller sees is computed upwards: `placed` is a condition on `projects`
 * naming those that give the caller a place in the tree (`@repo/authz` builds
 * it), and the query climbs from them. Names of hidden branches never leave the
 * database. `undefined` is a manager: every container, empty ones too.
 */
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { Database } from "../client.js";
import { deliverables, projectContainers, projects } from "../schema/tables.js";

/** `root_key` of the staff-only "No client" root. */
export const NO_CLIENT_ROOT = "none";

export interface ContainerFactRow {
  readonly id: string;
  readonly clientId: string | null;
  /** A project that gives the caller a place in the tree lies below it. */
  readonly leadsToWork: boolean;
}

export interface ContainerCrumb {
  readonly id: string;
  readonly name: string;
  readonly clientId: string | null;
}

/** Counts are of everything below that the caller sees, at any depth. */
export interface ChildContainer {
  readonly id: string;
  readonly name: string;
  readonly rowVersion: number;
  readonly containers: number;
  readonly projects: number;
}

export interface PlacedTree {
  readonly containers: { id: string; parentId: string | null; name: string }[];
  readonly projects: {
    id: string;
    containerId: string | null;
    name: string;
    status: string;
    dueAt: Date | null;
    videos: number;
  }[];
}

export interface ContainerMove {
  readonly id: string;
  readonly expectedRowVersion: number;
  readonly parentId: string | null;
  /** New depth less old depth, for the container and everything below it. */
  readonly shift: number;
}

export interface ContainerQueries {
  /** Live containers among `ids`, and whether each leads to the caller's work. */
  facts: (ids: readonly string[], placed: SQL | undefined) => Promise<ContainerFactRow[]>;
  /** From the top container down to `id`. Authorize `view` on `id` first: whoever sees it sees all above it. */
  path: (id: string) => Promise<ContainerCrumb[]>;
  /** The containers directly in `parentId` (null: directly under the client) that the caller sees, by name. */
  children: (at: { rootKey: string; parentId: string | null; placed: SQL | undefined }) => Promise<ChildContainer[]>;
  /**
   * The placed projects with every container above them, read in one statement,
   * so no name comes back without a project under it. `videos` is a condition on
   * `deliverables`: the ones to count.
   */
  placedTree: (placed: SQL, videos: SQL) => Promise<PlacedTree>;
  /** The container and everything below it. */
  subtree: (id: string) => Promise<{ id: string; depth: number }[]>;
  /**
   * One `UPDATE` for the whole subtree: the parent key includes the depth and is
   * checked at the end of the statement, so two statements would fail between
   * them. False when the container is no longer at `expectedRowVersion`; then
   * nothing changes.
   */
  move: (input: ContainerMove) => Promise<boolean>;
}

export function containerQueries(executor: Pick<Database, "execute">, workspaceId: string): ContainerQueries {
  const inWorkspace = eq(projectContainers.workspaceId, workspaceId);
  /** The placed projects of this workspace that are filed in a container. */
  const filed = (placed: SQL | undefined, rootKey?: string) =>
    and(
      eq(projects.workspaceId, workspaceId),
      rootKey === undefined ? undefined : eq(projects.rootKey, rootKey),
      sql`${projects.containerId} IS NOT NULL`,
      placed && sql`(${placed})`,
    )!;

  return {
    facts: async (ids, placed) => {
      if (ids.length === 0) return [];
      const asked = and(inWorkspace, inArray(projectContainers.id, [...ids]), sql`${projectContainers.deletedAt} IS NULL`)!;
      const { rows } = await executor.execute<{ id: string; client_id: string | null; leads: boolean }>(
        placed === undefined
          ? sql`SELECT id, client_id, true AS leads FROM ${projectContainers} WHERE ${asked}`
          : sql`
              WITH RECURSIVE above (id) AS (
                SELECT ${projects.containerId} FROM ${projects} WHERE ${filed(placed)}
                UNION
                SELECT c.parent_id FROM ${projectContainers} c JOIN above ON c.id = above.id
                 WHERE c.workspace_id = ${workspaceId} AND c.parent_id IS NOT NULL
              )
              SELECT id, client_id, id IN (SELECT above.id FROM above) AS leads FROM ${projectContainers} WHERE ${asked}`,
      );
      return rows.map((row) => ({ id: row.id, clientId: row.client_id, leadsToWork: row.leads }));
    },

    path: async (id) => {
      const { rows } = await executor.execute<{ id: string; name: string; client_id: string | null }>(sql`
        WITH RECURSIVE up AS (
          SELECT id, name, client_id, parent_id, depth FROM ${projectContainers}
           WHERE ${inWorkspace} AND ${projectContainers.id} = ${id} AND ${projectContainers.deletedAt} IS NULL
          UNION ALL
          SELECT c.id, c.name, c.client_id, c.parent_id, c.depth FROM ${projectContainers} c JOIN up ON c.id = up.parent_id
           WHERE c.workspace_id = ${workspaceId}
        )
        SELECT id, name, client_id FROM up ORDER BY depth`);
      return rows.map((row) => ({ id: row.id, name: row.name, clientId: row.client_id }));
    },

    children: async ({ rootKey, parentId, placed }) => {
      // `visible`: the containers holding a placed project, and all above them. `climb`
      // pairs each of those with every container it is in, itself included.
      const { rows } = await executor.execute<{
        id: string;
        name: string;
        row_version: number;
        containers: number;
        projects: number;
      }>(sql`
        WITH RECURSIVE filed (id, n) AS (
          SELECT ${projects.containerId}, count(*)::int FROM ${projects} WHERE ${filed(placed, rootKey)} GROUP BY 1
        ), visible (id, parent_id) AS (
          SELECT c.id, c.parent_id FROM ${projectContainers} c
           WHERE c.workspace_id = ${workspaceId} AND c.root_key = ${rootKey} AND c.deleted_at IS NULL
             AND ${placed === undefined ? sql`true` : sql`c.id IN (SELECT filed.id FROM filed)`}
          UNION
          SELECT c.id, c.parent_id FROM ${projectContainers} c JOIN visible ON c.id = visible.parent_id
           WHERE c.workspace_id = ${workspaceId}
        ), climb (leaf, id) AS (
          SELECT visible.id, visible.id FROM visible
          UNION ALL
          SELECT climb.leaf, visible.parent_id FROM climb JOIN visible ON visible.id = climb.id
           WHERE visible.parent_id IS NOT NULL
        )
        SELECT c.id, c.name, c.row_version, count(*)::int - 1 AS containers, coalesce(sum(filed.n), 0)::int AS projects
          FROM ${projectContainers} c
          JOIN climb ON climb.id = c.id
          LEFT JOIN filed ON filed.id = climb.leaf
         WHERE c.workspace_id = ${workspaceId} AND c.root_key = ${rootKey}
           AND c.parent_id IS NOT DISTINCT FROM ${parentId}::text
         GROUP BY c.id
         ORDER BY lower(c.name) COLLATE "C", c.id`);
      return rows.map(({ row_version: rowVersion, ...row }) => ({ ...row, rowVersion }));
    },

    placedTree: async (placed, videos) => {
      const { rows } = await executor.execute<{
        kind: "container" | "production";
        id: string;
        parent_id: string | null;
        name: string;
        status: string;
        due_at: Date | string | null;
        videos: number;
      }>(sql`
        WITH RECURSIVE placed AS (
          SELECT id, container_id, name, status, due_at,
                 (SELECT count(*)::int FROM ${deliverables}
                   WHERE ${deliverables.workspaceId} = ${workspaceId} AND ${deliverables.projectId} = ${projects.id}
                     AND ${deliverables.deletedAt} IS NULL AND (${videos})) AS videos
            FROM ${projects} WHERE ${eq(projects.workspaceId, workspaceId)} AND (${placed})
        ), above (id, parent_id, name) AS (
          SELECT c.id, c.parent_id, c.name FROM ${projectContainers} c
           WHERE c.workspace_id = ${workspaceId} AND c.id IN (SELECT placed.container_id FROM placed)
          UNION
          SELECT c.id, c.parent_id, c.name FROM ${projectContainers} c JOIN above ON c.id = above.parent_id
           WHERE c.workspace_id = ${workspaceId}
        )
        SELECT 'container' AS kind, id, parent_id, name, '' AS status, null::timestamptz AS due_at, 0 AS videos FROM above
        UNION ALL
        SELECT 'production', id, container_id, name, status, due_at, videos FROM placed`);
      const byName = <T extends { name: string; id: string }>(a: T, b: T) => {
        const [x, y] = [a.name.toLowerCase(), b.name.toLowerCase()];
        return x < y ? -1 : x > y ? 1 : a.id < b.id ? -1 : 1;
      };
      return {
        containers: rows
          .filter((row) => row.kind === "container")
          .map((row) => ({ id: row.id, parentId: row.parent_id, name: row.name }))
          .sort(byName),
        projects: rows
          .filter((row) => row.kind === "production")
          .map((row) => ({
            id: row.id,
            containerId: row.parent_id,
            name: row.name,
            status: row.status,
            dueAt: row.due_at === null ? null : new Date(row.due_at),
            videos: row.videos,
          }))
          .sort(byName),
      };
    },

    subtree: async (id) => {
      const { rows } = await executor.execute<{ id: string; depth: number }>(sql`${below(workspaceId, id)} SELECT id, depth FROM below ORDER BY depth, id`);
      return rows;
    },

    move: async ({ id, expectedRowVersion, parentId, shift }) => {
      const { rows } = await executor.execute(sql`
        ${below(workspaceId, id)}
        UPDATE ${projectContainers} AS c SET
          depth = c.depth + ${shift}::int,
          parent_id = CASE WHEN c.id = ${id} THEN ${parentId}::text ELSE c.parent_id END,
          row_version = c.row_version + (c.id = ${id})::int,
          event_seq = c.event_seq + (c.id = ${id})::int,
          updated_at = CASE WHEN c.id = ${id} THEN now() ELSE c.updated_at END
         WHERE c.workspace_id = ${workspaceId} AND c.id IN (SELECT below.id FROM below)
           AND EXISTS (SELECT 1 FROM ${projectContainers} top WHERE top.workspace_id = ${workspaceId}
                          AND top.id = ${id} AND top.row_version = ${expectedRowVersion} AND top.deleted_at IS NULL)
        RETURNING c.id`);
      return rows.length > 0;
    },
  };
}

function below(workspaceId: string, id: string): SQL {
  return sql`WITH RECURSIVE below AS (
    SELECT id, depth FROM ${projectContainers} WHERE workspace_id = ${workspaceId} AND id = ${id} AND deleted_at IS NULL
    UNION ALL
    SELECT c.id, c.depth FROM ${projectContainers} c JOIN below ON c.parent_id = below.id WHERE c.workspace_id = ${workspaceId}
  )`;
}
