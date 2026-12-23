import { sql } from "drizzle-orm";
import type { Database } from "../client.js";
import { projectFileMedia, projectFiles, versions, workspaceResources } from "../schema/tables.js";

export interface StorageUsage {
  /** Originals, library resources and project files; deleted ones too, until they are purged. */
  readonly billedBytes: number;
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
  const inWorkspace =
    of === undefined ? sql`true` : typeof of === "string" ? sql`workspace_id = ${of}` : sql`workspace_id IN ${[...of]}`;
  const { rows } = await executor.execute<{ workspace_id: string; billed: string; previews: string }>(sql`
    SELECT workspace_id,
           coalesce(sum(size_bytes) FILTER (WHERE NOT is_preview), 0)::bigint AS billed,
           coalesce(sum(size_bytes) FILTER (WHERE is_preview), 0)::bigint AS previews
      FROM (
        SELECT workspace_id, size_bytes,
               (original_key LIKE '%/previews/%' OR ltrim(original_key, '/') LIKE 'previews/%') AS is_preview
          FROM ${versions} WHERE ${inWorkspace}
        UNION ALL
        SELECT workspace_id, size_bytes, false FROM ${workspaceResources} WHERE ${inWorkspace}
        UNION ALL
        SELECT workspace_id, size_bytes, false FROM ${projectFiles} WHERE ${inWorkspace}
        UNION ALL
        SELECT workspace_id, size_bytes, true FROM ${projectFileMedia} WHERE ${inWorkspace}
      ) AS stored
     GROUP BY workspace_id`);
  return rows.map((row) => ({
    workspaceId: row.workspace_id,
    billedBytes: Number(row.billed),
    previewBytes: Number(row.previews),
  }));
}

/** One workspace's storage; zeros when it stores nothing. */
export async function storageUsage(executor: Pick<Database, "execute">, workspaceId: string): Promise<StorageUsage> {
  const [row] = await sumBilledStorage(executor, workspaceId);
  return { billedBytes: row?.billedBytes ?? 0, previewBytes: row?.previewBytes ?? 0 };
}
