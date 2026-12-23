/**
 * Appending an outbox event (ARCHITECTURE §6.4), always inside the command's
 * transaction so the event commits with the state change and its audit row
 * (Invariant 9). The payload is checked against the catalogue here, so a bad
 * payload fails the command instead of becoming a poison event later.
 */
import { outboxEvents, type ScopedRepository } from "@repo/db";
import {
  CURRENT_SCHEMA_VERSION,
  EVENT_CATALOGUE,
  type EventActor,
  type EventPayload,
  type EventType,
} from "@repo/events";
import type { WorkspaceStatus } from "@repo/shared";
import type { ReviewAuditSource } from "./audit.js";

export interface AppendEventInput<T extends EventType> {
  readonly type: T;
  /** The aggregate row and its `event_seq` after this command's update. */
  readonly aggregate: { readonly id: string; readonly seq: number };
  readonly actor: EventActor;
  readonly payload: EventPayload<T>;
}

export class InvalidEventError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidEventError";
  }
}

export async function appendEvent<T extends EventType>(tx: ScopedRepository, input: AppendEventInput<T>): Promise<void> {
  const entry = EVENT_CATALOGUE[input.type];
  const parsed = entry.payload.safeParse(input.payload);
  if (!parsed.success) throw new InvalidEventError(`${input.type}: ${parsed.error.message}`);
  await tx.insert(outboxEvents).values({
    type: input.type,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    aggregateType: entry.aggregateType,
    aggregateId: input.aggregate.id,
    aggregateSeq: input.aggregate.seq,
    actor: input.actor,
    payload: parsed.data as Record<string, unknown>,
  });
}

/** `workspace.status_changed`, once for a command that moves the workspace, however many steps it takes. */
export async function appendStatusChanged(tx: ScopedRepository, from: WorkspaceStatus, now: { readonly status: WorkspaceStatus; readonly rowVersion: number }): Promise<void> {
  if (from === now.status) return;
  await appendEvent(tx, {
    type: "workspace.status_changed",
    aggregate: { id: tx.workspaceId, seq: now.rowVersion },
    actor: { kind: "system", id: "billing" },
    payload: { from, to: now.status },
  });
}

/** The event actor of an audit source: as given, else the member, else the system cause. */
export function eventActorOf(source: ReviewAuditSource): EventActor {
  if (source.eventActor !== undefined) return source.eventActor;
  if (source.actorUserId) return { kind: "member", id: source.actorUserId };
  return { kind: "system", id: source.cause ?? "system" };
}
