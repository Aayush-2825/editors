import { appendEvent, checkPaymentPages, issueMonthlyInvoice, remindOfGrace, runGraceCheck, voidStaleStorageInvoices, type PageCheckers, type PageClosers, type SentGraceReminder } from "@repo/commands";
import {
  createRepository,
  desc,
  eq,
  generateId,
  lt,
  storageUsageSnapshots,
  workspaces,
  type Database,
  type ScopedRepository,
} from "@repo/db";
import { listWorkspaceIds } from "@repo/db/lookups";
import { computeStorageQuotaState, STORAGE_QUOTA_LEVELS } from "@repo/shared";

/**
 * The day's storage snapshot (B7-PLAN §5.4, §5.5): one row per workspace and
 * UTC day, rewritten if the job runs again. When it stands at a higher level
 * (80%, 100%, the hard stop) than the snapshot before it, the owners are told,
 * through an event in the same transaction. "Before it" is today's own row on
 * a second run, so a retry repeats nothing, and nothing else has to be stored.
 *
 * Both levels are judged against today's plan. The upsert holds today's row,
 * so of two runs at once the second sees what the first stored.
 */
export async function computeWorkspaceStorageUsage(db: Database, workspaceId: string, now = new Date()) {
  const snapshotDate = now.toISOString().slice(0, 10);
  return createRepository(db)
    .systemScope(workspaceId, "storage metering")
    .transaction(async (tx) => {
      const [ws] = await tx.select({ planConfig: workspaces.planConfig }).from(workspaces).limit(1);
      if (!ws) return null;
      const usage = await tx.storageUsage();

      // The day's allowance is kept with the bytes: the usage line of a later invoice is worked out from both.
      const measured = { ...usage, quotaBytes: ws.planConfig.storageQuotaBytes, overageEnabled: ws.planConfig.overageEnabled };
      const id = generateId();
      // On a conflict nothing changes yet: the row comes back as the last run left it, locked.
      const [today] = await tx
        .insert(storageUsageSnapshots)
        .values({ id, ...measured, egressBytes: 0, snapshotDate })
        .onConflictDoUpdate({
          target: [storageUsageSnapshots.workspaceId, storageUsageSnapshots.snapshotDate],
          set: { snapshotDate },
        })
        .returning({ id: storageUsageSnapshots.id, billedBytes: storageUsageSnapshots.billedBytes });
      if (!today) throw new Error("the storage snapshot was not stored");

      let before: { billedBytes: number } | undefined = today;
      if (today.id === id) {
        [before] = await tx
          .select({ billedBytes: storageUsageSnapshots.billedBytes })
          .from(storageUsageSnapshots)
          .where(lt(storageUsageSnapshots.snapshotDate, snapshotDate))
          .orderBy(desc(storageUsageSnapshots.snapshotDate))
          .limit(1);
      } else {
        await tx.update(storageUsageSnapshots).set(measured).where(eq(storageUsageSnapshots.id, today.id));
      }

      const stateAt = (billedBytes: number) => computeStorageQuotaState({ ...ws.planConfig, billedBytes });
      const quotaState = stateAt(usage.billedBytes);
      const { level } = quotaState;
      const rank = STORAGE_QUOTA_LEVELS.indexOf(level);
      if (level !== "ok" && rank > STORAGE_QUOTA_LEVELS.indexOf(stateAt(before?.billedBytes ?? 0).level)) {
        await appendEvent(tx, {
          type: "workspace.storage_level_raised",
          // Snapshots have no `event_seq`; the level orders a day's events.
          aggregate: { id: today.id, seq: rank },
          actor: { kind: "system", id: "storage-snapshot" },
          payload: { snapshotId: today.id, level },
        });
      }
      return { ...usage, quotaState };
    });
}

/**
 * Daily: every workspace's snapshot. One that fails does not stop the rest; the
 * job then fails, and its retry is safe. Returns how many were stored.
 */
export async function snapshotAllStorage(db: Database, now = new Date()): Promise<number> {
  const failed: string[] = [];
  let stored = 0;
  for (const { workspaceId } of await listWorkspaceIds(db)) {
    try {
      if (await computeWorkspaceStorageUsage(db, workspaceId, now)) stored++;
    } catch (error) {
      failed.push(`${workspaceId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (failed.length > 0) throw new Error(`${failed.length} storage snapshot(s) failed, first ${failed[0]}`);
  return stored;
}

/** Told of a workspace whose step failed; the others go on. */
export type OnWorkspaceError = (workspaceId: string, error: unknown) => void;

const alertOf =
  (step: string): OnWorkspaceError =>
  (workspaceId, error) =>
    console.error(`[alert] [worker] ${step} failed for workspace ${workspaceId}: ${error instanceof Error ? error.message : String(error)}`);

/** Runs `work` for every workspace, one after another; one that throws is reported and stops no other. */
async function forEachWorkspace(db: Database, step: string, onError: OnWorkspaceError | undefined, work: (repo: ScopedRepository) => Promise<void>) {
  const repository = createRepository(db);
  const alert = alertOf(step);
  for (const { workspaceId } of await listWorkspaceIds(db)) {
    try {
      await work(repository.systemScope(workspaceId, step));
    } catch (error) {
      alert(workspaceId, error);
      onError?.(workspaceId, error);
    }
  }
}

/**
 * Hourly (§4.4): locks every workspace whose plan invoice is past its grace
 * period. The check itself is `runGraceCheck` in `@repo/commands`, the same
 * one the platform console runs; returns the workspaces it locked.
 */
export async function enforceOverdueGracePeriods(db: Database, onError?: OnWorkspaceError): Promise<string[]> {
  const transitioned: string[] = [];
  await forEachWorkspace(db, "overdue invoice enforcement", onError, async (repo) => {
    const result = await runGraceCheck(repo, { actorUserId: null });
    if (result.transitionedToReadOnly) transitioned.push(repo.workspaceId);
  });
  return transitioned;
}

/** Hourly: the owners are told of an overdue plan invoice that is still inside its grace. Returns what was told now. */
export async function remindOfGracePeriods(db: Database, onError?: OnWorkspaceError): Promise<SentGraceReminder[]> {
  const reminded: SentGraceReminder[] = [];
  await forEachWorkspace(db, "remind of overdue invoices", onError, async (repo) => void reminded.push(...(await remindOfGrace(repo))));
  return reminded;
}

/** Hourly: the invoice of every automatic workspace whose period has begun. Returns the invoices written. */
export async function issueDueInvoices(db: Database, onError?: OnWorkspaceError, now = new Date()): Promise<string[]> {
  const written: string[] = [];
  await forEachWorkspace(db, "monthly invoice", onError, async (repo) => {
    const result = await issueMonthlyInvoice(repo, now);
    if (result.outcome === "written") written.push(result.invoiceId!);
  });
  return written;
}

/** Hourly: storage purchases unpaid after 7 days become `void`. Never plan invoices. Returns the voided ids. */
export async function voidStaleStorageInvoicesOf(db: Database, onError?: OnWorkspaceError, pages: PageClosers = {}): Promise<string[]> {
  const voided: string[] = [];
  await forEachWorkspace(db, "void stale storage invoices", onError, async (repo) => void voided.push(...(await voidStaleStorageInvoices(repo, new Date(), pages))));
  return voided;
}

/** Daily: the providers are asked about pages no message has settled. Returns the attempts first seen paid there. */
export async function checkPaymentPagesOf(db: Database, pages: PageCheckers, onError?: OnWorkspaceError, now = new Date()): Promise<string[]> {
  const seen: string[] = [];
  await forEachWorkspace(db, "provider check", onError, async (repo) => void seen.push(...(await checkPaymentPages(repo, pages, now)).seenPaid));
  return seen;
}
