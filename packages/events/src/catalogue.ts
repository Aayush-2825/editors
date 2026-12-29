/**
 * The event catalogue (ARCHITECTURE §6.4). Every outbox event type, its
 * aggregate and its payload, at `schema_version` 1. Payloads carry ids and the
 * facts of the transition only: never names, email addresses, tokens or (apart
 * from the transcode request, which the worker needs) storage keys. Consumers
 * load current state when they run.
 *
 * A payload is checked when the command appends it and again when the relay
 * claims it; a stored payload that no longer parses is a poison event.
 */
import { COMMENT_MENTIONS_LIMIT, COMMENT_AUDIENCES, GRACE_REMINDERS, STORAGE_QUOTA_LEVELS, workspaceStatusSchema } from "@repo/shared";
import { z } from "zod";

const id = z.string().min(1);
const nullableId = id.nullable();

export const EARNING_STATUSES = [
  "accrued",
  "already_paid",
  "no_payee",
  "no_rate",
  "payouts_disabled",
  "not_per_deliverable",
] as const;
export type EarningStatus = (typeof EARNING_STATUSES)[number];

/** What a final approval did to the ledger (D6); null when the completion was not a final approval. */
export const earningOutcomeSchema = z
  .strictObject({
    status: z.enum(EARNING_STATUSES),
    ledgerEntryId: id.optional(),
    payeeUserId: nullableId,
  })
  .nullable();
export type EarningOutcome = z.infer<typeof earningOutcomeSchema>;

const reviewRef = {
  requestId: id,
  projectId: id,
  /** A video's own ids; null for anything else under review, which `subject` names. */
  deliverableId: nullableId,
  versionId: nullableId,
  taskId: nullableId,
  subject: z.strictObject({ kind: z.enum(["script_version", "storyboard_version"]), containerId: id, versionId: id }).optional(),
};

/** What a review event is about is named once: a video by its two ids, anything else by `subject`. */
const reviewPayload = <Shape extends z.ZodRawShape>(shape: Shape) =>
  z.strictObject({ ...reviewRef, ...shape }).refine((payload) => {
    const { deliverableId, versionId, taskId, subject } = payload as z.infer<z.ZodObject<typeof reviewRef>>;
    return subject === undefined ? deliverableId !== null && versionId !== null : deliverableId === null && versionId === null && taskId === null;
  }, "A review event names one subject.");

export const EVENT_CATALOGUE = {
  "review.requested": {
    aggregateType: "review_request",
    payload: reviewPayload({
      stage: z.enum(["internal", "client"]),
      rule: z.enum(["any", "all"]),
      isFinal: z.boolean(),
      seatIds: z.array(id),
    }),
  },
  "review.decided": {
    aggregateType: "review_request",
    payload: reviewPayload({
      decisionId: id,
      seatId: id,
      decision: z.enum(["approve", "request_changes"]),
      decidedBy: z.strictObject({ kind: z.enum(["member", "client", "guest"]), id }),
      outcome: z.enum(["open", "approved", "changes_requested"]),
    }),
  },
  "review.completed": {
    aggregateType: "review_request",
    payload: reviewPayload({
      outcome: z.enum(["approved", "changes_requested"]),
      stage: z.enum(["internal", "client"]),
      isFinal: z.boolean(),
      cause: z.enum(["decision", "seat_ineligible", "reviewers_amended"]),
      earning: earningOutcomeSchema,
    }),
  },
  "review.cancelled": {
    aggregateType: "review_request",
    payload: reviewPayload({
      command: z.enum(["cancel", "expire"]),
      reason: z.string().nullable(),
    }),
  },
  "review.superseded": {
    aggregateType: "review_request",
    payload: reviewPayload({ byVersionId: id }),
  },
  "review.reviewers_amended": {
    aggregateType: "review_request",
    payload: reviewPayload({ addedSeatIds: z.array(id), removedSeatIds: z.array(id) }),
  },
  "review.no_eligible_reviewers": {
    aggregateType: "review_request",
    payload: reviewPayload({ cause: z.string().min(1) }),
  },
  /** A version was sent to the client (B6-PLAN §5.1). Client seats also have their `review.requested`. */
  "delivery.sent_to_client": {
    aggregateType: "review_request",
    payload: z.strictObject({
      requestId: id,
      versionId: id,
      deliverableId: id,
      projectId: id,
      shareLinkId: nullableId,
      guestSeatIds: z.array(id),
    }),
  },
  "version.upload_completed": {
    aggregateType: "version",
    payload: z.strictObject({
      versionId: id,
      deliverableId: id,
      projectId: id,
      taskId: nullableId,
      versionNumber: z.number().int().positive(),
      uploadedBy: id,
      newDeliverable: z.boolean(),
    }),
  },
  "version.transcode_requested": {
    aggregateType: "version",
    payload: z.strictObject({
      workspaceId: id,
      assetId: id,
      versionId: id,
      originalObjectKey: id,
      previewPrefix: id,
    }),
  },
  "project_file.preview_requested": {
    aggregateType: "project_file",
    payload: z.strictObject({ workspaceId: id, projectFileId: id }),
  },
  /** An upload is in place: the worker reads it and makes its renditions. */
  "storyboard.image_uploaded": {
    aggregateType: "storyboard",
    payload: z.strictObject({ workspaceId: id, imageId: id }),
  },
  "storyboard.export_requested": {
    aggregateType: "storyboard",
    payload: z.strictObject({ workspaceId: id, exportId: id }),
  },
  /** Cards or arrows of a board changed; ids only. */
  "canvas.changed": {
    aggregateType: "project",
    payload: z.strictObject({ projectId: id, canvasId: id }),
  },
  "canvas.published": {
    aggregateType: "project",
    /** `tellClient` when the manager ticked it: only then is anyone written to. */
    payload: z.strictObject({ projectId: id, canvasId: id, publicationId: id, number: z.number().int().positive(), tellClient: z.boolean().optional() }),
  },
  "version.ready": {
    aggregateType: "version",
    payload: z.strictObject({
      versionId: id,
      deliverableId: id,
      projectId: id,
      taskId: nullableId,
      versionNumber: z.number().int().positive(),
      uploadedBy: id,
      supersededRequestIds: z.array(id),
    }),
  },
  "version.failed": {
    aggregateType: "version",
    payload: z.strictObject({
      versionId: id,
      deliverableId: id,
      projectId: id,
      taskId: nullableId,
      versionNumber: z.number().int().positive(),
      uploadedBy: id,
    }),
  },
  "share_link.created": {
    aggregateType: "share_link",
    payload: z.strictObject({
      shareLinkId: id,
      projectId: nullableId,
      scopeType: z.string().min(1),
      deliverableId: nullableId,
      mode: z.string().min(1),
    }),
  },
  "share_link.revoked": {
    aggregateType: "share_link",
    payload: z.strictObject({ shareLinkId: id, projectId: nullableId }),
  },
  /** The final files were handed over (F8). */
  "deliverable.delivered": {
    aggregateType: "deliverable",
    payload: z.strictObject({ deliverableId: id, projectId: id }),
  },
  "deliverable.payable_editor_changed": {
    aggregateType: "deliverable",
    payload: z.strictObject({
      deliverableId: id,
      projectId: id,
      taskId: nullableId,
      from: nullableId,
      to: nullableId,
      earning: earningOutcomeSchema,
    }),
  },
  "project.access_requested": {
    aggregateType: "project_access_request",
    payload: z.strictObject({ requestId: id, projectId: id, userId: id }),
  },
  "project.access_decided": {
    aggregateType: "project_access_request",
    payload: z.strictObject({ requestId: id, projectId: id, userId: id, decision: z.enum(["approve", "decline"]) }),
  },
  "member.access_changed": {
    aggregateType: "workspace_member",
    payload: z.strictObject({
      userId: id,
      change: z.enum(["removed", "role_changed", "grant_removed", "assignment_removed"]),
      projectIds: z.array(id),
    }),
  },
  /** A daily snapshot stands at a higher level than the one before it (B7-PLAN §5.5). The aggregate is the snapshot. */
  "workspace.storage_level_raised": {
    aggregateType: "storage_snapshot",
    payload: z.strictObject({ snapshotId: id, level: z.enum(STORAGE_QUOTA_LEVELS).exclude(["ok"]) }),
  },
  /** A task was made for someone. */
  "task.assigned": {
    aggregateType: "task",
    payload: z.strictObject({ taskId: id, projectId: id, assigneeId: id }),
  },
  /** A member or a client commented on a version (F4). */
  "comment.created": {
    aggregateType: "comment",
    payload: z.strictObject({
      commentId: id,
      versionId: id,
      deliverableId: id,
      projectId: id,
      audience: z.enum(COMMENT_AUDIENCES),
      parentId: nullableId,
      /** Told by `comment.mentioned` instead. Absent when the comment names nobody. */
      mentionedUserIds: z.array(id).max(COMMENT_MENTIONS_LIMIT).optional(),
    }),
  },
  /** A comment on anything named these people (CONVERSATIONS-PLAN §6). */
  "comment.mentioned": {
    aggregateType: "comment",
    payload: z.strictObject({ commentId: id, mentionedUserIds: z.array(id).min(1).max(COMMENT_MENTIONS_LIMIT) }),
  },
  /** A person published a version of a script; the requests on older versions that it closed. */
  "script.version_published": {
    aggregateType: "script_version",
    payload: z.strictObject({
      scriptId: id,
      versionId: id,
      projectId: nullableId,
      versionNumber: z.number().int().positive(),
      supersededRequestIds: z.array(id),
    }),
  },
  "storyboard.version_published": {
    aggregateType: "storyboard_version",
    payload: z.strictObject({
      storyboardId: id,
      versionId: id,
      projectId: id,
      versionNumber: z.number().int().positive(),
      supersededRequestIds: z.array(id),
    }),
  },
  /** An idea became a project. */
  "script.converted": {
    aggregateType: "script",
    payload: z.strictObject({ scriptId: id, projectId: id }),
  },
  /** A direct message, or one that names people. */
  "chat.message_created": {
    aggregateType: "message",
    payload: z.strictObject({ messageId: id, channelId: id, mentionedUserIds: z.array(id) }),
  },
  /** One person was given raw folders and files; one event each (FOLDERS-V2-AND-HIERARCHY-PLAN §11). */
  "raw.assigned": {
    aggregateType: "project",
    payload: z.strictObject({ projectId: id, memberId: id, folderIds: z.array(id), fileIds: z.array(id) }),
  },
  /** The monthly job wrote an invoice. */
  "billing.invoice_issued": {
    aggregateType: "invoice",
    payload: z.strictObject({ invoiceId: id }),
  },
  "billing.payment_confirmed": {
    aggregateType: "invoice",
    payload: z.strictObject({ invoiceId: id, storageGb: z.number().int().positive().nullable(), restored: z.boolean() }),
  },
  "billing.payment_failed": {
    aggregateType: "invoice",
    payload: z.strictObject({ invoiceId: id }),
  },
  /** An invoice that is not due yet, once for each number of days left. */
  "billing.payment_due": {
    aggregateType: "invoice",
    payload: z.strictObject({ invoiceId: id, daysLeft: z.number().int().nonnegative() }),
  },
  /** An overdue plan invoice, before it locks the workspace: each kind once for an invoice. */
  "billing.grace_reminder": {
    aggregateType: "invoice",
    payload: z.strictObject({ invoiceId: id, kind: z.enum(GRACE_REMINDERS) }),
  },
  /** By a platform admin. The reason stays in the audit log. */
  "billing.invoice_voided": {
    aggregateType: "invoice",
    payload: z.strictObject({ invoiceId: id }),
  },
  "billing.grace_extended": {
    aggregateType: "invoice",
    payload: z.strictObject({ invoiceId: id, until: z.iso.datetime() }),
  },
  /** Whatever moved it; the seq is its row version. An admin's reason stays in the audit log. */
  "workspace.status_changed": {
    aggregateType: "workspace",
    payload: z.strictObject({ from: workspaceStatusSchema, to: workspaceStatusSchema }),
  },
  /** The grace period ended and the workspace became read-only. */
  "workspace.grace_ended": {
    aggregateType: "workspace",
    payload: z.strictObject({ invoiceIds: z.array(id) }),
  },
} as const satisfies Record<string, { aggregateType: string; payload: z.ZodType }>;

export type EventType = keyof typeof EVENT_CATALOGUE;
export type EventPayload<T extends EventType> = z.infer<(typeof EVENT_CATALOGUE)[T]["payload"]>;
export type AggregateTypeOf<T extends EventType> = (typeof EVENT_CATALOGUE)[T]["aggregateType"];

export const EVENT_TYPES = Object.keys(EVENT_CATALOGUE) as EventType[];
export const CURRENT_SCHEMA_VERSION = 1;

export const isEventType = (type: string): type is EventType => Object.hasOwn(EVENT_CATALOGUE, type);

/** Who caused an event (§6.4); `system` events name their cause as the id. */
export type EventActor = { kind: "member" | "client" | "guest" | "system"; id: string } | null;

export type ParsedPayload =
  | { readonly ok: true; readonly type: EventType; readonly payload: Record<string, unknown> }
  | { readonly ok: false; readonly error: string };

/**
 * Checks a stored event against the catalogue: known type, known schema
 * version, matching aggregate, valid payload. Anything else is poison.
 */
export function parseEventPayload(event: {
  readonly type: string;
  readonly schemaVersion: number;
  readonly aggregateType: string;
  readonly payload: unknown;
}): ParsedPayload {
  if (!isEventType(event.type)) return { ok: false, error: `unknown event type ${event.type}` };
  if (event.schemaVersion !== CURRENT_SCHEMA_VERSION) {
    return { ok: false, error: `${event.type} has no schema version ${event.schemaVersion}` };
  }
  const entry = EVENT_CATALOGUE[event.type];
  if (event.aggregateType !== entry.aggregateType) {
    return { ok: false, error: `${event.type} belongs to ${entry.aggregateType}, not ${event.aggregateType}` };
  }
  const parsed = entry.payload.safeParse(event.payload);
  if (!parsed.success) {
    return { ok: false, error: `${event.type} payload: ${z.prettifyError(parsed.error).slice(0, 1000)}` };
  }
  return { ok: true, type: event.type, payload: parsed.data as Record<string, unknown> };
}
