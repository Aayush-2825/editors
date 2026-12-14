/**
 * Billing commands behind the platform console (F11), and the owner notices
 * they share with the provider webhook.
 */
import { getBillingProvider } from "@repo/billing";
import { overdueLockPath } from "@repo/domain";
import {
  and,
  auditLogs,
  eq,
  generateId,
  inArray,
  isNotNull,
  lt,
  workspaceInvoices,
  workspaceMembers,
  workspaces,
  type createRepository,
  type ScopedRepository,
} from "@repo/db";
import { GRACE_PERIOD_DAYS, type BillingProviderName } from "@repo/shared";
import { ApiHttpError } from "../lib/errors.js";
import type { Complete } from "../lib/idempotency.js";
import type { NotificationService } from "../services/notifications.js";
import type { AuditSource } from "./support.js";
import { workspaces as workspaceCommands } from "./workspaces.js";

export interface OwnerNotice {
  readonly type: "payment_overdue" | "billing" | "storage_alert";
  readonly title: string;
  readonly body: string;
  readonly linkUrl?: string;
  readonly dedupeKey?: string;
}

export function ownerNotifier(
  repository: ReturnType<typeof createRepository>,
  notifications: NotificationService | undefined,
) {
  return async (workspaceId: string, notice: OwnerNotice): Promise<void> => {
    if (!notifications) return;
    const owners = await repository
      .systemScope(workspaceId, "notify workspace owners")
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(eq(workspaceMembers.role, "agency_owner"));
    for (const owner of owners) {
      await notifications.notify({ workspaceId, userId: owner.userId, ...notice });
    }
  };
}

export interface NewInvoice {
  readonly amountCents: number;
  readonly currency: string;
  readonly provider: BillingProviderName;
  readonly dueAt?: string;
  readonly appUrl: string;
  readonly audit: AuditSource;
  readonly metadata?: Record<string, unknown>;
  /** A storage purchase: the GB the invoice buys. */
  readonly storageGb?: number;
}

/** A workspace may have this many storage invoices awaiting payment. */
export const OPEN_STORAGE_INVOICE_LIMIT = 3;

/**
 * The invoice, its audit row and the stored idempotent response commit
 * together. Payment is confirmed only by the provider webhook.
 */
export async function createInvoice(repo: ScopedRepository, input: NewInvoice, complete: Complete) {
  const [workspace] = await repo
    .select({ name: workspaces.name })
    .from(workspaces)
    .where(eq(workspaces.id, repo.workspaceId))
    .limit(1);
  if (!workspace) throw new ApiHttpError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");

  const session = await getBillingProvider(input.provider).createCheckoutSession({
    workspaceId: repo.workspaceId,
    workspaceName: workspace.name,
    amountCents: input.amountCents,
    currency: input.currency,
    successUrl: `${input.appUrl}/billing`,
    cancelUrl: `${input.appUrl}/billing`,
  });

  return repo.transaction(async (tx) => {
    if (input.storageGb) {
      // Purchases take turns on the workspace row, so the limit counts them all.
      await tx
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(eq(workspaces.id, repo.workspaceId))
        .for("update");
      const unpaid = await tx
        .select({ id: workspaceInvoices.id })
        .from(workspaceInvoices)
        .where(
          and(isNotNull(workspaceInvoices.storageGb), inArray(workspaceInvoices.status, ["open", "overdue"])),
        );
      if (unpaid.length >= OPEN_STORAGE_INVOICE_LIMIT) {
        throw new ApiHttpError(
          409,
          "STORAGE_INVOICE_LIMIT",
          `You have ${OPEN_STORAGE_INVOICE_LIMIT} unpaid storage invoices. Pay one, or contact support, before buying more.`,
        );
      }
    }
    const [created] = await tx
      .insert(workspaceInvoices)
      .values({
        id: generateId(),
        provider: input.provider,
        externalId: session.externalId,
        amountCents: input.amountCents,
        currency: input.currency,
        status: "open",
        storageGb: input.storageGb ?? null,
        dueAt: input.dueAt ? new Date(input.dueAt) : new Date(Date.now() + 7 * 86_400_000),
      })
      .returning();
    await tx.insert(auditLogs).values({
      id: generateId(),
      actorUserId: input.audit.actorUserId,
      action: input.storageGb ? "billing.storage_purchase_requested" : "billing.invoice_created",
      targetType: "invoice",
      targetId: created!.id,
      ipAddress: input.audit.ipAddress ?? null,
      userAgent: input.audit.userAgent ?? null,
      metadata: {
        amountCents: input.amountCents,
        currency: input.currency,
        provider: input.provider,
        ...(input.storageGb ? { gigabytes: input.storageGb } : {}),
        ...input.metadata,
      },
    });
    const body = { invoice: created!, checkoutUrl: session.checkoutUrl };
    await complete(tx, body);
    return body;
  });
}

/** What the workspace's plan costs; 409 until the platform has priced it. */
export async function planPrice(repo: ScopedRepository) {
  const [workspace] = await repo
    .select({ planConfig: workspaces.planConfig })
    .from(workspaces)
    .where(eq(workspaces.id, repo.workspaceId))
    .limit(1);
  const plan = workspace?.planConfig;
  if (!plan?.priceCents) {
    throw new ApiHttpError(
      409,
      "PLAN_PRICE_NOT_SET",
      "Your plan has no price yet. Contact support to arrange payment.",
    );
  }
  return { amountCents: plan.priceCents, currency: plan.currency ?? "USD", tierName: plan.tierName };
}

/** What `gigabytes` of extra storage cost; 409 until the platform has priced it. */
export async function storagePrice(repo: ScopedRepository, gigabytes: number) {
  const [workspace] = await repo
    .select({ planConfig: workspaces.planConfig })
    .from(workspaces)
    .where(eq(workspaces.id, repo.workspaceId))
    .limit(1);
  const plan = workspace?.planConfig;
  if (!plan?.storagePricePerGbCents) {
    throw new ApiHttpError(
      409,
      "STORAGE_PRICE_NOT_SET",
      "Extra storage has no price yet. Contact support to add it.",
    );
  }
  return {
    amountCents: gigabytes * plan.storagePricePerGbCents,
    currency: plan.currency ?? "USD",
    pricePerGbCents: plan.storagePricePerGbCents,
  };
}

/**
 * Reminds owners of open invoices and, past the grace period, marks them
 * overdue and locks the workspace (§4.4) in one transaction.
 */
export async function runGraceCheck(
  repo: ScopedRepository,
  notify: ReturnType<typeof ownerNotifier>,
  audit: AuditSource,
) {
  const { workspaceId } = repo;
  const cutoff = new Date(Date.now() - GRACE_PERIOD_DAYS * 86_400_000);
  const overdue = await repo
    .select({ id: workspaceInvoices.id })
    .from(workspaceInvoices)
    .where(and(eq(workspaceInvoices.status, "open"), lt(workspaceInvoices.dueAt, cutoff)));
  const open = await repo
    .select({ id: workspaceInvoices.id, dueAt: workspaceInvoices.dueAt })
    .from(workspaceInvoices)
    .where(eq(workspaceInvoices.status, "open"));

  // Remind the owner while the grace period is still running.
  for (const invoice of open) {
    const days = Math.max(0, Math.ceil((invoice.dueAt.getTime() - Date.now()) / 86_400_000));
    const due = `${days} day${days === 1 ? "" : "s"}`;
    await notify(workspaceId, {
      type: "payment_overdue",
      title: days > 0 ? `Invoice due in ${due}` : "Payment overdue — grace period running",
      body:
        days > 0
          ? `Payment for invoice ${invoice.id} is due in ${due}. The workspace stays writable until the grace period ends.`
          : `Payment for invoice ${invoice.id} is overdue. After ${GRACE_PERIOD_DAYS} days the workspace becomes read-only until the payment is confirmed.`,
      linkUrl: "/billing",
      dedupeKey: `billing-reminder:${invoice.id}:${days}`,
    });
  }

  if (overdue.length > 0) {
    await repo.transaction(async (tx) => {
      for (const invoice of overdue) {
        await tx.update(workspaceInvoices).set({ status: "overdue" }).where(eq(workspaceInvoices.id, invoice.id));
      }
      // Stepped lock: active → past_due → read_only, each a versioned, audited system move.
      await workspaceCommands.runSystemBillingCommands(tx, (row) => overdueLockPath(row.status), {
        ...audit,
        action: "workspace.grace_read_only",
        metadata: { overdueCount: overdue.length },
      });
    });
    await notify(workspaceId, {
      type: "payment_overdue",
      title: "Workspace is now read-only",
      body: `The grace period of ${GRACE_PERIOD_DAYS} days ended with ${overdue.length} unpaid invoice${overdue.length === 1 ? "" : "s"}. Uploads, edits and comments are paused until the payment is confirmed. Existing files and playback stay available.`,
      linkUrl: "/billing",
      dedupeKey: `billing-read-only:${overdue.map((i) => i.id).join("-")}`,
    });
  }

  return { transitionedToReadOnly: overdue.length > 0, overdueCount: overdue.length };
}
