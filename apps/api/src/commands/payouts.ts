import {
  auditLogs,
  eq,
  generateId,
  payoutRequests,
  workspaceMembers,
  type ScopedRepository,
} from "@repo/db";
import { payoutRequestMachine, type Actor, type PayoutRequestState } from "@repo/domain";
import type { WorkspaceStatus } from "@repo/shared";
import { ApiHttpError } from "../lib/errors.js";
import { assertFresh, assertWritableFor, versioned, type AuditSource } from "./support.js";

export type PayoutRequestRow = typeof payoutRequests.$inferSelect;

export interface ReviewPayoutInput {
  readonly requestId: string;
  readonly to: "approved" | "paid" | "rejected";
  readonly expectedRowVersion: number;
  readonly externalReference?: string;
  readonly note?: string;
  readonly actor: Actor;
  readonly workspaceStatus: WorkspaceStatus;
  readonly audit: AuditSource;
}

const notFound = () =>
  new ApiHttpError(404, "PAYOUT_REQUEST_NOT_FOUND", "Payout request not found.");
const project = (row: PayoutRequestRow) => row;

/**
 * `payouts.review` (§4.4, D13): approve, mark paid or reject a payout request.
 * D13 runs in the domain guard with the workspace's current owners; an owner
 * settling their own request as the only owner is recorded as `self_settled`.
 * Audited in the same transaction.
 */
export async function review(
  repo: ScopedRepository,
  input: ReviewPayoutInput,
): Promise<PayoutRequestRow> {
  assertWritableFor(null, null, input.workspaceStatus);

  return repo.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(payoutRequests)
      .where(eq(payoutRequests.id, input.requestId))
      .limit(1);
    if (!existing) throw notFound();
    assertFresh("payout_request", existing, input.expectedRowVersion, project);

    const owners = await tx
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(eq(workspaceMembers.role, "agency_owner"));
    const result = payoutRequestMachine.transitionTo({
      from: existing.status as PayoutRequestState,
      to: input.to,
      actor: input.actor,
      context: {
        requesterId: existing.editorUserId,
        ownerUserIds: owners.map((owner) => owner.userId),
      },
    });
    const selfSettled = result.effects.includes("self_settled");

    const now = new Date();
    const updated = await versioned("payout_request", project, notFound, () =>
      tx.updateVersioned(payoutRequests, {
        id: existing.id,
        expectedRowVersion: input.expectedRowVersion,
        set: {
          status: result.to,
          externalReference: input.externalReference ?? existing.externalReference,
          note: input.note ?? existing.note,
          reviewedById: input.audit.actorUserId,
          reviewedAt: now,
          updatedAt: now,
          ...(selfSettled ? { selfSettled: true } : {}),
        },
      }),
    );

    await tx.insert(auditLogs).values({
      id: generateId(),
      actorUserId: input.audit.actorUserId,
      action: `payout.request_${result.to}`,
      targetType: "payout_request",
      targetId: existing.id,
      ipAddress: input.audit.ipAddress ?? null,
      userAgent: input.audit.userAgent ?? null,
      metadata: {
        editorUserId: existing.editorUserId,
        amountCents: existing.amountCents,
        externalReference: input.externalReference ?? null,
        command: result.command,
        from: existing.status,
        to: result.to,
        selfSettled,
      },
    });

    return updated;
  });
}

export const payouts = { review };
