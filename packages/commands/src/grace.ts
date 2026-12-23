/**
 * The grace check (§4.4, B7a): the one place that decides a workspace has
 * waited long enough for a plan payment and locks it. The API's "run grace
 * check" and the worker's hourly job both call it.
 *
 * Lock order (ARCHITECTURE §6.6): the workspace row first (`FOR NO KEY UPDATE`),
 * then the due invoices in ascending id. A payment takes the same order, so
 * the two queue up instead of deadlocking.
 */
import {
  and,
  auditLogs,
  eq,
  generateId,
  inArray,
  isNotNull,
  isNull,
  lt,
  workspaceInvoices,
  workspaces,
  type ScopedRepository,
} from "@repo/db";
import { SYSTEM_ACTOR, overdueLockPath, workspaceBillingMachine } from "@repo/domain";
import { GRACE_PERIOD_DAYS } from "@repo/shared";
import { appendEvent } from "./events.js";

const DAY_MS = 86_400_000;

/** An unpaid storage purchase older than this is abandoned and voided. */
export const STALE_STORAGE_INVOICE_DAYS = 7;

export interface GraceAuditSource {
  /** The platform admin who ran it from the console; `null` for the worker. */
  readonly actorUserId: string | null;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

export interface GraceCheckResult {
  /** Plan invoices past their grace period, `open` or already `overdue`. */
  readonly overdueCount: number;
  readonly invoiceIds: readonly string[];
  readonly transitionedToReadOnly: boolean;
}

const NOTHING_DUE: GraceCheckResult = { overdueCount: 0, invoiceIds: [], transitionedToReadOnly: false };

/**
 * Plan invoices (storage is optional and never dunned) in `open` or `overdue`
 * whose grace period has passed. Until `grace_until` exists (B7b) that is
 * `due_at + 7 days`, also for a failed payment (Q2).
 */
const dueInvoices = (now: Date) =>
  and(
    isNull(workspaceInvoices.storageGb),
    inArray(workspaceInvoices.status, ["open", "overdue"]),
    lt(workspaceInvoices.dueAt, new Date(now.getTime() - GRACE_PERIOD_DAYS * DAY_MS)),
  );

/**
 * Marks the workspace's due plan invoices `overdue` and, once, runs the
 * stepped lock `active → past_due → read_only`. A workspace already
 * `read_only` or `suspended` is left alone. Safe to repeat. `repo` is the
 * workspace's own scope (`systemScope` for the worker and the console).
 */
export async function runGraceCheck(
  repo: ScopedRepository,
  source: GraceAuditSource,
  now: Date = new Date(),
): Promise<GraceCheckResult> {
  // Cheap look without a lock, so the hourly job does not lock every workspace.
  const [candidate] = await repo.select({ id: workspaceInvoices.id }).from(workspaceInvoices).where(dueInvoices(now)).limit(1);
  if (!candidate) return NOTHING_DUE;

  return repo.transaction(async (tx) => {
    // The workspace before any invoice, the same order as a payment.
    const [workspace] = await tx
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, tx.workspaceId))
      .limit(1)
      .for("no key update");
    if (!workspace || workspace.status === "read_only" || workspace.status === "suspended") return NOTHING_DUE;

    const due = await tx
      .select({ id: workspaceInvoices.id, status: workspaceInvoices.status })
      .from(workspaceInvoices)
      .where(dueInvoices(now))
      .orderBy(workspaceInvoices.id)
      .for("no key update");
    if (due.length === 0) return NOTHING_DUE;

    const open = due.filter((invoice) => invoice.status === "open").map((invoice) => invoice.id);
    if (open.length > 0) {
      await tx.update(workspaceInvoices).set({ status: "overdue" }).where(inArray(workspaceInvoices.id, open));
    }

    const invoiceIds = due.map((invoice) => invoice.id);
    let row = workspace;
    for (const command of overdueLockPath(workspace.status)) {
      const result = workspaceBillingMachine.transition({
        from: row.status,
        command,
        actor: SYSTEM_ACTOR,
        context: { lockSource: row.lockSource },
      });
      const previousStatus = row.status;
      row = await tx.updateVersioned(workspaces, {
        id: row.id,
        expectedRowVersion: row.rowVersion,
        set: {
          status: result.to,
          lockSource: result.to === "read_only" ? "overdue" : null,
          updatedAt: new Date(),
        },
      });
      await tx.insert(auditLogs).values({
        id: generateId(),
        actorUserId: source.actorUserId,
        action: "workspace.grace_read_only",
        targetType: "workspace",
        targetId: row.id,
        ipAddress: source.ipAddress ?? null,
        userAgent: source.userAgent ?? null,
        metadata: {
          command,
          previousStatus,
          nextStatus: result.to,
          overdueCount: due.length,
          invoiceIds,
          graceDays: GRACE_PERIOD_DAYS,
        },
      });
    }
    await appendEvent(tx, {
      type: "workspace.grace_ended",
      aggregate: { id: row.id, seq: row.eventSeq },
      actor: { kind: "system", id: "grace-check" },
      payload: { invoiceIds },
    });
    return { overdueCount: due.length, invoiceIds, transitionedToReadOnly: true };
  });
}

const staleStorage = (now: Date) =>
  and(
    isNotNull(workspaceInvoices.storageGb),
    eq(workspaceInvoices.status, "open"),
    lt(workspaceInvoices.createdAt, new Date(now.getTime() - STALE_STORAGE_INVOICE_DAYS * DAY_MS)),
  );

/**
 * Voids the workspace's storage invoices still `open` after 7 days, so the
 * limit of unpaid purchases counts only live ones. Plan invoices are never
 * voided here. Locks like a payment (workspace, then invoices by id), so a
 * payment that arrives meanwhile either lands first or is honoured after the
 * void (`confirmPayment` records it as paid after void).
 */
export async function voidStaleStorageInvoices(
  repo: ScopedRepository,
  now: Date = new Date(),
): Promise<string[]> {
  const [candidate] = await repo.select({ id: workspaceInvoices.id }).from(workspaceInvoices).where(staleStorage(now)).limit(1);
  if (!candidate) return [];

  return repo.transaction(async (tx) => {
    await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, tx.workspaceId)).for("no key update");
    const stale = await tx
      .select({ id: workspaceInvoices.id, storageGb: workspaceInvoices.storageGb, createdAt: workspaceInvoices.createdAt })
      .from(workspaceInvoices)
      .where(staleStorage(now))
      .orderBy(workspaceInvoices.id)
      .for("no key update");
    if (stale.length === 0) return [];

    await tx
      .update(workspaceInvoices)
      .set({ status: "void" })
      .where(inArray(workspaceInvoices.id, stale.map((invoice) => invoice.id)));
    for (const invoice of stale) {
      await tx.insert(auditLogs).values({
        id: generateId(),
        actorUserId: null,
        action: "billing.invoice_voided_stale",
        targetType: "invoice",
        targetId: invoice.id,
        metadata: { storageGb: invoice.storageGb, createdAt: invoice.createdAt.toISOString(), afterDays: STALE_STORAGE_INVOICE_DAYS },
      });
    }
    return stale.map((invoice) => invoice.id);
  });
}
