import { auditLogs, generateId, type ScopedRepository } from "@repo/db";
import type { EventActor } from "@repo/events";
import { eventActorOf } from "./events.js";

/** Who and why, for the audit rows a review command writes in its transaction. */
export interface ReviewAuditSource {
  readonly actorUserId: string | null;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
  /** What caused a system move (`version_ready`, `request_completed`, `seat_ineligible`, ...). */
  readonly cause?: string;
  /** Who the outbox events of the command name (§6.4); defaults to the member, else the system cause. */
  readonly eventActor?: EventActor;
}

export const SYSTEM_SOURCE = (cause: string): ReviewAuditSource => ({ actorUserId: null, cause });

export async function writeReviewAudit(
  tx: ScopedRepository,
  source: ReviewAuditSource,
  entry: {
    readonly action: string;
    readonly targetType: string;
    readonly targetId: string;
    readonly metadata?: Record<string, unknown>;
  },
): Promise<void> {
  await tx.insert(auditLogs).values({
    id: generateId(),
    actorUserId: source.actorUserId,
    action: entry.action,
    targetType: entry.targetType,
    targetId: entry.targetId,
    ipAddress: source.ipAddress ?? null,
    userAgent: source.userAgent ?? null,
    metadata: {
      ...(source.cause ? { cause: source.cause } : {}),
      ...entry.metadata,
      ...(source.actorUserId ? {} : { actor: eventActorOf(source) }),
    },
  });
}
