import { sql, type SQL } from "drizzle-orm";
import type { Database } from "../client.js";
import { deliverables, projectFileMedia, projectFiles, projects, storyboardImages, storyboards, versions, workspaceResources } from "../schema/tables.js";

export interface StorageUsage {
  /** Originals, library resources, project files and frame images; deleted ones too, until they are purged. */
  readonly billedBytes: number;
  /** The part of `billedBytes` that is deleted and waits for its purge. */
  readonly deletedBytes: number;
  /** Derived preview files: shown, never billed. */
  readonly previewBytes: number;
}

/**
 * The only storage sum in the product (B7-PLAN §5.4): what each workspace
 * stores, of one workspace, of some or of all. A new kind of stored object is added here
 * and nowhere else. The key patterns are `isDerivedPreviewKey` in SQL.
 *
 * Open upload reservations are not part of it: only the upload gate counts them.
 */
export async function sumBilledStorage(
  executor: Pick<Database, "execute">,
  of?: string | readonly string[],
): Promise<(StorageUsage & { readonly workspaceId: string })[]> {
  if (typeof of === "object" && of.length === 0) return [];
  const inWorkspace = (column: SQL) =>
    of === undefined ? sql`true` : typeof of === "string" ? sql`${column} = ${of}` : sql`${column} IN ${[...of]}`;
  const { rows } = await executor.execute<{ workspace_id: string; billed: string; deleted: string; previews: string }>(sql`
    SELECT workspace_id,
           coalesce(sum(size_bytes) FILTER (WHERE NOT is_preview), 0)::bigint AS billed,
           coalesce(sum(size_bytes) FILTER (WHERE is_deleted AND NOT is_preview), 0)::bigint AS deleted,
           coalesce(sum(size_bytes) FILTER (WHERE is_preview), 0)::bigint AS previews
      FROM (
        SELECT v.workspace_id, v.size_bytes,
               (v.original_key LIKE '%/previews/%' OR ltrim(v.original_key, '/') LIKE 'previews/%') AS is_preview,
               (v.deleted_at IS NOT NULL OR d.deleted_at IS NOT NULL OR p.deleted_at IS NOT NULL) AS is_deleted
          FROM ${versions} v
          JOIN ${deliverables} d ON d.id = v.deliverable_id
          JOIN ${projects} p ON p.id = d.project_id
         WHERE ${inWorkspace(sql`v.workspace_id`)}
        UNION ALL
        SELECT workspace_id, size_bytes, false, false FROM ${workspaceResources} WHERE ${inWorkspace(sql`workspace_id`)}
        UNION ALL
        SELECT f.workspace_id, f.size_bytes, false, (f.deleted_at IS NOT NULL OR p.deleted_at IS NOT NULL)
          FROM ${projectFiles} f
          JOIN ${projects} p ON p.id = f.project_id
         WHERE ${inWorkspace(sql`f.workspace_id`)}
        UNION ALL
        SELECT workspace_id, size_bytes, true, false FROM ${projectFileMedia} WHERE ${inWorkspace(sql`workspace_id`)}
        UNION ALL
        SELECT i.workspace_id, i.size_bytes, false, (b.deleted_at IS NOT NULL OR p.deleted_at IS NOT NULL)
          FROM ${storyboardImages} i
          JOIN ${storyboards} b ON b.id = i.storyboard_id
          JOIN ${projects} p ON p.id = b.project_id
         WHERE ${inWorkspace(sql`i.workspace_id`)}
      ) AS stored
     GROUP BY workspace_id`);
  return rows.map((row) => ({
    workspaceId: row.workspace_id,
    billedBytes: Number(row.billed),
    deletedBytes: Number(row.deleted),
    previewBytes: Number(row.previews),
  }));
}

/** One workspace's storage; zeros when it stores nothing. */
export async function storageUsage(executor: Pick<Database, "execute">, workspaceId: string): Promise<StorageUsage> {
  const [row] = await sumBilledStorage(executor, workspaceId);
  return { billedBytes: row?.billedBytes ?? 0, deletedBytes: row?.deletedBytes ?? 0, previewBytes: row?.previewBytes ?? 0 };
}
