import { runGraceCheck, voidStaleStorageInvoices } from "@repo/commands";
import {
  and,
  createRepository,
  eq,
  generateId,
  projectFiles,
  storageUsageSnapshots,
  versions,
  workspaceResources,
  workspaces,
  type Database,
} from "@repo/db";
import { listWorkspaceIds } from "@repo/db/lookups";
import {
  computeStorageQuotaState,
  isDerivedPreviewKey,
} from "@repo/shared";

export async function computeWorkspaceStorageUsage(
  db: Database,
  workspaceId: string,
) {
  const repo = createRepository(db).systemScope(workspaceId, "storage metering");
  const [ws] = await repo
    .select({ id: workspaces.id, planConfig: workspaces.planConfig })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);

  if (!ws) return null;

  const [versionRows, resources, files] = await Promise.all([
    repo
      .select({
        sizeBytes: versions.sizeBytes,
        sourceKey: versions.originalKey,
      })
      .from(versions)
      .where(eq(versions.workspaceId, workspaceId)),
    repo
      .select({ sizeBytes: workspaceResources.sizeBytes })
      .from(workspaceResources)
      .where(eq(workspaceResources.workspaceId, workspaceId)),
    repo
      .select({ sizeBytes: projectFiles.sizeBytes })
      .from(projectFiles)
      .where(eq(projectFiles.workspaceId, workspaceId)),
  ]);

  let billedBytes = 0;
  let previewBytes = 0;
  for (const v of versionRows) {
    const sz = Number(v.sizeBytes ?? 0);
    if (v.sourceKey && isDerivedPreviewKey(v.sourceKey)) {
      previewBytes += sz;
    } else {
      billedBytes += sz;
    }
  }
  for (const r of resources) {
    billedBytes += Number(r.sizeBytes ?? 0);
  }
  for (const f of files) {
    billedBytes += Number(f.sizeBytes ?? 0);
  }

  const snapshotDate = new Date().toISOString().slice(0, 10);
  const [existing] = await repo
    .select({ id: storageUsageSnapshots.id })
    .from(storageUsageSnapshots)
    .where(
      and(
        eq(storageUsageSnapshots.workspaceId, workspaceId),
        eq(storageUsageSnapshots.snapshotDate, snapshotDate),
      ),
    )
    .limit(1);

  if (existing) {
    await repo
      .update(storageUsageSnapshots)
      .set({ billedBytes, previewBytes })
      .where(eq(storageUsageSnapshots.id, existing.id));
  } else {
    await repo.insert(storageUsageSnapshots).values({
      id: generateId(),
      workspaceId,
      billedBytes,
      previewBytes,
      egressBytes: 0,
      snapshotDate,
    });
  }

  const quotaState = computeStorageQuotaState({
    billedBytes,
    quotaBytes: ws.planConfig.storageQuotaBytes,
    overageEnabled: ws.planConfig.overageEnabled,
  });

  return { billedBytes, previewBytes, quotaState };
}

/**
 * Hourly (§4.4): locks every workspace whose plan invoice is past its grace
 * period. The check itself is `runGraceCheck` in `@repo/commands`, the same
 * one the platform console runs; returns the workspaces it locked.
 */
export async function enforceOverdueGracePeriods(db: Database): Promise<string[]> {
  const repository = createRepository(db);
  const transitioned: string[] = [];
  for (const { workspaceId } of await listWorkspaceIds(db)) {
    const repo = repository.systemScope(workspaceId, "overdue invoice enforcement");
    const result = await runGraceCheck(repo, { actorUserId: null });
    if (result.transitionedToReadOnly) transitioned.push(workspaceId);
  }
  return transitioned;
}

/** Hourly: storage purchases unpaid after 7 days become `void`. Never plan invoices. Returns the voided ids. */
export async function voidStaleStorageInvoicesOf(db: Database): Promise<string[]> {
  const repository = createRepository(db);
  const voided: string[] = [];
  for (const { workspaceId } of await listWorkspaceIds(db)) {
    const repo = repository.systemScope(workspaceId, "void stale storage invoices");
    voided.push(...(await voidStaleStorageInvoices(repo)));
  }
  return voided;
}
