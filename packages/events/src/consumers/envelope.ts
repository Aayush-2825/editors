/**
 * The job a consumer queue carries: the outbox event as the relay wrote it
 * (`eventEnvelope` in `relay.ts`). A consumer re-checks the payload against the
 * catalogue, so a job that does not parse fails instead of acting on garbage.
 */
import { z } from "zod";
import { isEventType, parseEventPayload, type EventPayload, type EventType } from "../catalogue.js";

const envelopeSchema = z.object({
  eventId: z.string().regex(/^\d+$/),
  type: z.string().min(1),
  schemaVersion: z.number().int(),
  workspaceId: z.string().min(1),
  aggregateType: z.string().min(1),
  aggregateId: z.string().min(1),
  aggregateSeq: z.number().int(),
  actor: z.object({ kind: z.string(), id: z.string() }).nullable(),
  occurredAt: z.string(),
  payload: z.record(z.string(), z.unknown()),
});

export interface ConsumerEvent<T extends EventType = EventType> {
  readonly eventId: string;
  readonly type: T;
  readonly workspaceId: string;
  readonly aggregateId: string;
  readonly aggregateSeq: number;
  readonly actor: { readonly kind: string; readonly id: string } | null;
  readonly occurredAt: string;
  readonly payload: EventPayload<T>;
}

export class InvalidConsumerEventError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidConsumerEventError";
  }
}

export function parseConsumerEvent(data: unknown): ConsumerEvent {
  const envelope = envelopeSchema.safeParse(data);
  if (!envelope.success) throw new InvalidConsumerEventError(`consumer job is not an event envelope: ${envelope.error.message}`);
  const value = envelope.data;
  const checked = parseEventPayload({
    type: value.type,
    schemaVersion: value.schemaVersion,
    aggregateType: value.aggregateType,
    payload: value.payload,
  });
  if (!checked.ok) throw new InvalidConsumerEventError(checked.error);
  if (!isEventType(value.type)) throw new InvalidConsumerEventError(`unknown event type ${value.type}`);
  return {
    eventId: value.eventId,
    type: value.type,
    workspaceId: value.workspaceId,
    aggregateId: value.aggregateId,
    aggregateSeq: value.aggregateSeq,
    actor: value.actor,
    occurredAt: value.occurredAt,
    payload: checked.payload as ConsumerEvent["payload"],
  };
}

/** Narrows an event to one type. */
export const isEvent = <T extends EventType>(event: ConsumerEvent, type: T): event is ConsumerEvent<T> =>
  event.type === type;
