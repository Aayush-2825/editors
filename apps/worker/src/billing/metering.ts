import {
  and,
  createRepository,
  eq,
  generateId,
  isNull,
  lt,
  projectFiles,
  storageUsageSnapshots,
  versions,
  workspaceInvoices,
  workspaceResources,
  workspaces,
  writeAuditLog,
  type Database,
} from "@repo/db";
import { listWorkspaceIds } from "@repo/db/lookups";
import { overdueLockPath, SYSTEM_ACTOR, workspaceBillingMachine } from "@repo/domain";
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
          isNull(workspaceInvoices.storageGb), // Optional purchases never lock anyone.
          lt(workspaceInvoices.dueAt, cutoff),
        ),
      );

    for (const row of overdue) {
      // Stepped lock (§4.4), the same moves as the api grace check: each
      // step is judged by the billing machine as the system, versioned and
      // audited, all in one transaction with the invoice, so a failed run is
      // picked up again by the next.
      const locked = await repo.transaction(async (tx) => {
        await tx
          .update(workspaceInvoices)
          .set({ status: "overdue" })
          .where(eq(workspaceInvoices.id, row.invoiceId));

        const [ws] = await tx
          .select()
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .limit(1)
          .for("update");
        if (!ws) return false;
        const path = overdueLockPath(ws.status);
        let current = ws;
        for (const command of path) {
          const result = workspaceBillingMachine.transition({
            from: current.status,
            command,
            actor: SYSTEM_ACTOR,
          });
          current = await tx.updateVersioned(workspaces, {
            id: workspaceId,
            expectedRowVersion: current.rowVersion,
            set: {
              status: result.to,
              lockSource: result.to === "read_only" ? "overdue" : null,
              updatedAt: new Date(),
            },
          });
          await writeAuditLog(tx, {
            workspaceId,
            action: "workspace.grace_read_only",
            targetType: "workspace",
            targetId: workspaceId,
            metadata: {
              invoiceId: row.invoiceId,
              graceDays: GRACE_PERIOD_DAYS,
              command,
              previousStatus: result.from,
              nextStatus: result.to,
            },
          });
        }
        return path.length > 0;
      });
      if (locked) transitioned.push(workspaceId);
    }
  }

  return transitioned;
}
