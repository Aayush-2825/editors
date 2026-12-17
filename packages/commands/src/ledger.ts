/**
 * Automatic ledger earnings (D6, Invariant 14), in the caller's transaction.
 *
 * - `per_deliverable`: a final request that completes approved pays its
 *   deliverable's `payable_editor_id` once. Later approvals of newer versions
 *   find the earning already there (`already_paid`).
 * - `per_task`: the system moving a task to `approved` pays its assignee once
 *   per `(task, editor)`; approving the task again after a new version does not.
 *
 * Uniqueness is the partial unique indexes on `editor_ledger_entries`; the
 * insert is `ON CONFLICT DO NOTHING`, which needs only INSERT, the one right
 * `app_runtime` has on the ledger. Workspace, member, user and profile rows are
 * read without locks: the caller already holds the deliverable chain, and
 * §6.6 puts those tables before `deliverables`, so locking them here could
 * deadlock against a command that moves access.
 */
import {
  and,
  editorCompensationProfiles,
  editorLedgerEntries,
  eq,
  generateId,
  isNull,
  users,
  workspaceMembers,
  workspaces,
  type ScopedRepository,
} from "@repo/db";
import type { EarningOutcome } from "@repo/events";
import type { PayoutRateMode } from "@repo/shared";
import { writeReviewAudit, type ReviewAuditSource } from "./audit.js";

interface PayeeRate {
  readonly rateMode: PayoutRateMode;
  readonly rateCents: number;
  readonly currency: string;
}

type Eligibility =
  | { readonly ok: true; readonly rate: PayeeRate | null }
  | { readonly ok: false; readonly status: "payouts_disabled" | "no_payee" };

/** Payouts on, the payee still an editor of the workspace with a live account, and their rate. */
async function payeeEligibility(tx: ScopedRepository, payeeUserId: string | null): Promise<Eligibility> {
  const [workspace] = await tx.select({ payoutsEnabled: workspaces.payoutsEnabled }).from(workspaces).limit(1);
  if (!workspace?.payoutsEnabled) return { ok: false, status: "payouts_disabled" };
  if (!payeeUserId) return { ok: false, status: "no_payee" };

  const [member] = await tx
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(eq(workspaceMembers.userId, payeeUserId), isNull(users.deletedAt)))
    .limit(1);
  if (member?.role !== "editor") return { ok: false, status: "no_payee" };

  const [profile] = await tx
    .select({
      rateMode: editorCompensationProfiles.rateMode,
      rateCents: editorCompensationProfiles.rateCents,
      currency: editorCompensationProfiles.currency,
    })
    .from(editorCompensationProfiles)
    .where(eq(editorCompensationProfiles.userId, payeeUserId))
    .limit(1);
  return { ok: true, rate: profile ?? null };
}

export interface DeliverableEarningInput {
  readonly deliverable: { readonly id: string; readonly projectId: string; readonly taskId: string | null; readonly name: string };
  readonly payeeUserId: string | null;
  /** The final, approved request the earning is for. */
  readonly requestId: string;
  readonly source: ReviewAuditSource;
}

/** D6 `per_deliverable`: one earning per deliverable, for its payable editor. */
export async function accrueDeliverableEarning(
  tx: ScopedRepository,
  input: DeliverableEarningInput,
): Promise<NonNullable<EarningOutcome>> {
  const eligibility = await payeeEligibility(tx, input.payeeUserId);
  if (!eligibility.ok) return { status: eligibility.status, payeeUserId: input.payeeUserId };
  const payeeUserId = input.payeeUserId!;
  const { rate } = eligibility;
  if (rate && rate.rateMode !== "per_deliverable") return { status: "not_per_deliverable", payeeUserId };
  if (!rate || rate.rateCents <= 0) return { status: "no_rate", payeeUserId };

  const id = generateId();
  const inserted = await tx
    .insert(editorLedgerEntries)
    .values({
      id,
      editorUserId: payeeUserId,
      projectId: input.deliverable.projectId,
      taskId: input.deliverable.taskId,
      deliverableId: input.deliverable.id,
      reviewRequestId: input.requestId,
      entryType: "earning",
      accrualMode: "per_deliverable",
      amountCents: rate.rateCents,
      currency: rate.currency,
      note: `Final approval: ${input.deliverable.name}`,
      createdById: input.source.actorUserId,
    })
    .onConflictDoNothing()
    .returning({ id: editorLedgerEntries.id });
  if (inserted.length === 0) return { status: "already_paid", payeeUserId };

  await writeReviewAudit(tx, input.source, {
    action: "ledger.earning_accrued",
    targetType: "ledger_entry",
    targetId: id,
    metadata: {
      accrualMode: "per_deliverable",
      editorUserId: payeeUserId,
      deliverableId: input.deliverable.id,
      reviewRequestId: input.requestId,
      before: null,
      after: { amountCents: rate.rateCents, currency: rate.currency },
    },
  });
  return { status: "accrued", ledgerEntryId: id, payeeUserId };
}

export interface TaskEarningInput {
  readonly task: { readonly id: string; readonly projectId: string; readonly assigneeId: string | null; readonly title: string };
  readonly source: ReviewAuditSource;
}

/**
 * D6 `per_task`: when the system moves a task to `approved`, its assignee earns
 * once, if they are an editor whose profile is `per_task`. Nothing happens for
 * any other rate mode, so a `per_deliverable` editor is never paid twice.
 */
export async function accrueTaskEarning(
  tx: ScopedRepository,
  input: TaskEarningInput,
): Promise<NonNullable<EarningOutcome>> {
  const payeeUserId = input.task.assigneeId;
  const eligibility = await payeeEligibility(tx, payeeUserId);
  if (!eligibility.ok) return { status: eligibility.status, payeeUserId };
  const { rate } = eligibility;
  if (!rate || rate.rateMode !== "per_task") return { status: "not_per_deliverable", payeeUserId };
  if (rate.rateCents <= 0) return { status: "no_rate", payeeUserId };

  const id = generateId();
  const inserted = await tx
    .insert(editorLedgerEntries)
    .values({
      id,
      editorUserId: payeeUserId!,
      projectId: input.task.projectId,
      taskId: input.task.id,
      entryType: "earning",
      accrualMode: "per_task",
      amountCents: rate.rateCents,
      currency: rate.currency,
      note: `Task approved: ${input.task.title}`,
      createdById: input.source.actorUserId,
    })
    .onConflictDoNothing()
    .returning({ id: editorLedgerEntries.id });
  if (inserted.length === 0) return { status: "already_paid", payeeUserId };

  await writeReviewAudit(tx, input.source, {
    action: "ledger.earning_accrued",
    targetType: "ledger_entry",
    targetId: id,
    metadata: {
      accrualMode: "per_task",
      editorUserId: payeeUserId,
      taskId: input.task.id,
      before: null,
      after: { amountCents: rate.rateCents, currency: rate.currency },
    },
  });
  return { status: "accrued", ledgerEntryId: id, payeeUserId };
}
