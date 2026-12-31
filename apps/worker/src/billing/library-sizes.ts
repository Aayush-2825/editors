/**
 * The one-off correction of library sizes written before the server measured
 * them (BILLING-AUTOMATION-PLAN §2.3). Dry unless told to write; safe to run again.
 * Everything is measured first, so what `beforeWrite` is given is what gets written.
 */
import { createRepository, eq, workspaceResources, workspaces, type Database } from "@repo/db";
import { listWorkspaceIds } from "@repo/db/lookups";
import { computeStorageQuotaState } from "@repo/shared";
import { librarySize, type StorageClient } from "@repo/storage";

export interface LibrarySizeReport {
  readonly workspaceId: string;
  /** Billed bytes of the whole workspace, as it is and as it would be. */
  readonly beforeBytes: number;
  readonly afterBytes: number;
  /** Set when the change crosses 80%, 100% or the hard stop, either way. */
  readonly levels: { readonly before: string; readonly after: string } | null;
  /** The only record of the old figures. */
  readonly changed: { readonly id: string; readonly title: string; readonly fromBytes: number; readonly toBytes: number }[];
}

export interface LibrarySizePlan {
  readonly workspaces: readonly LibrarySizeReport[];
  /** Workspaces that could not be measured, and why. */
  readonly failed: readonly string[];
}

const reason = (workspaceId: string, error: unknown) => `${workspaceId}: ${error instanceof Error ? error.message : String(error)}`;

export async function backfillLibrarySizes(
  db: Database,
  storage: StorageClient,
  { apply, beforeWrite }: { apply: boolean; beforeWrite?: (plan: LibrarySizePlan) => void | Promise<void> },
) {
  const repository = createRepository(db);
  const reports: LibrarySizeReport[] = [];
  const failed: string[] = [];
  for (const { workspaceId } of await listWorkspaceIds(db)) {
    try {
      const repo = repository.systemScope(workspaceId, "library size backfill");
      const rows = await repo.select().from(workspaceResources);
      const changed: LibrarySizeReport["changed"] = [];
      for (const row of rows) {
        const toBytes = await librarySize(storage, workspaceId, row.url);
        if (toBytes !== row.sizeBytes) changed.push({ id: row.id, title: row.title, fromBytes: row.sizeBytes, toBytes });
      }
      if (changed.length === 0) continue;
      const [workspace] = await repo.select({ planConfig: workspaces.planConfig }).from(workspaces).limit(1);
      const { billedBytes } = await repo.storageUsage();
      const afterBytes = changed.reduce((total, row) => total - row.fromBytes + row.toBytes, billedBytes);
      const levelAt = (bytes: number) => computeStorageQuotaState({ ...workspace!.planConfig, billedBytes: bytes }).level;
      const [before, after] = [levelAt(billedBytes), levelAt(afterBytes)];
      reports.push({ workspaceId, beforeBytes: billedBytes, afterBytes, levels: before === after ? null : { before, after }, changed });
    } catch (error) {
      // Storage did not answer, say: this workspace is left as it was.
      failed.push(reason(workspaceId, error));
    }
  }
  await beforeWrite?.({ workspaces: reports, failed: [...failed] });
  const unwritten: string[] = [];
  for (const { workspaceId, changed } of apply ? reports : []) {
    try {
      await repository.systemScope(workspaceId, "library size backfill").transaction(async (tx) => {
        for (const row of changed) await tx.update(workspaceResources).set({ sizeBytes: row.toBytes }).where(eq(workspaceResources.id, row.id));
      });
    } catch (error) {
      unwritten.push(workspaceId);
      failed.push(reason(workspaceId, error));
    }
  }
  return { applied: apply, workspaces: reports, failed, unwritten };
}
