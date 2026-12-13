import {
  and,
  createRepository,
  eq,
  generateId,
  lt,
  storageUsageSnapshots,
  videoVersions,
  workspaceInvoices,
  workspaceResources,
  workspaces,
  writeAuditLog,
  type Database,
} from "@repo/db";
import { listWorkspaceIds } from "@repo/db/lookups";
import {
  computeStorageQuotaState,
  GRACE_PERIOD_DAYS,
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

  const [versions, resources] = await Promise.all([
    repo
      .select({
        sizeBytes: videoVersions.fileSizeBytes,
        sourceKey: videoVersions.originalObjectKey,
      })
      .from(videoVersions)
      .where(eq(videoVersions.workspaceId, workspaceId)),
    repo
      .select({ sizeBytes: workspaceResources.sizeBytes })
      .from(workspaceResources)
      .where(eq(workspaceResources.workspaceId, workspaceId)),
  ]);

  let billedBytes = 0;
  let previewBytes = 0;
  for (const v of versions) {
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

export async function enforceOverdueGracePeriods(db: Database): Promise<string[]> {
  const cutoff = new Date(Date.now() - GRACE_PERIOD_DAYS * 86_400_000);
  const repository = createRepository(db);
  const transitioned: string[] = [];

  for (const { workspaceId } of await listWorkspaceIds(db)) {
    const repo = repository.systemScope(workspaceId, "overdue invoice enforcement");
    const overdue = await repo
      .select({ invoiceId: workspaceInvoices.id })
      .from(workspaceInvoices)
      .where(
        and(
          eq(workspaceInvoices.status, "open"),
          lt(workspaceInvoices.dueAt, cutoff),
        ),
      );

    for (const row of overdue) {
      await repo
        .update(workspaceInvoices)
        .set({ status: "overdue" })
        .where(eq(workspaceInvoices.id, row.invoiceId));

      const [ws] = await repo
        .select({ status: workspaces.status })
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId))
        .limit(1);

      if (ws && ws.status === "active") {
        await repo
          .update(workspaces)
          .set({ status: "read_only", updatedAt: new Date() })
          .where(eq(workspaces.id, workspaceId));

        await writeAuditLog(repo, {
          workspaceId,
          action: "workspace.grace_read_only",
          targetType: "workspace",
          targetId: workspaceId,
          metadata: { invoiceId: row.invoiceId, graceDays: GRACE_PERIOD_DAYS },
        });
        transitioned.push(workspaceId);
      }
    }
  }

  return transitioned;
}
