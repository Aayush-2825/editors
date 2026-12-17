/**
 * Access changes (§5.8, A8b). A command that moves someone's access records
 * `member.access_changed` in its own transaction (the durable event the
 * realtime-access consumer republishes) and, strictly after the transaction
 * has committed, publishes the same change on `realtime:access` so every
 * realtime node evicts that user's sockets at once. The direct publish is best
 * effort; the event is the backstop.
 *
 *   const access = new AccessChanges();
 *   await repo.transaction((tx) => access.record(tx, { ... }));
 *   await access.publish(deps.redis);
 */
import { appendEvent } from "@repo/commands";
import { eq, workspaceMembers, type ScopedRepository } from "@repo/db";
import { REALTIME_ACCESS_CHANNEL, type AccessChange, type AccessChangedEvent } from "@repo/shared";
import type { Redis } from "ioredis";

export interface AccessChangeInput {
  /** `workspace_members.id`: the aggregate. */
  readonly memberId: string;
  readonly userId: string;
  readonly change: AccessChange;
  /** The projects affected; empty for a change that covers the whole workspace. */
  readonly projectIds?: readonly string[];
  /** The member's `permission_epoch` after the change (the event's aggregate seq). */
  readonly epoch: number;
  readonly actorUserId: string | null;
}

/** The member's current epoch inside the transaction; 0 when the row is gone. */
export async function currentEpoch(tx: ScopedRepository, memberId: string): Promise<number> {
  const [row] = await tx
    .select({ epoch: workspaceMembers.permissionEpoch })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.id, memberId))
    .limit(1);
  return row?.epoch ?? 0;
}

export class AccessChanges {
  private readonly pending: AccessChangedEvent[] = [];

  async record(tx: ScopedRepository, input: AccessChangeInput): Promise<void> {
    const projectIds = [...new Set(input.projectIds ?? [])];
    await appendEvent(tx, {
      type: "member.access_changed",
      aggregate: { id: input.memberId, seq: input.epoch },
      actor: input.actorUserId ? { kind: "member", id: input.actorUserId } : { kind: "system", id: "access_change" },
      payload: { userId: input.userId, change: input.change, projectIds },
    });
    this.pending.push({ workspaceId: tx.workspaceId, userId: input.userId, change: input.change, projectIds });
  }

  /** Call after the transaction has committed. Never throws: Redis down must not fail a committed command. */
  async publish(redis: Redis | undefined, log: (message: string) => void = console.error): Promise<void> {
    if (!redis) return;
    const events = this.pending.splice(0);
    for (const event of events) {
      try {
        await redis.publish(REALTIME_ACCESS_CHANNEL, JSON.stringify(event));
      } catch (error) {
        log(`[api] Could not publish access change for ${event.userId}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
}
