/**
 * Transactional outbox and consumer bookkeeping (ARCHITECTURE §6.4, §6.5, §7.2).
 * The statuses are shared so the database CHECKs and the relay agree.
 */

/** `outbox_events.status`: `claimed` rows whose claim expired count as pending again. */
export const OUTBOX_EVENT_STATUSES = ["pending", "claimed", "published", "dead"] as const;
export type OutboxEventStatus = (typeof OUTBOX_EVENT_STATUSES)[number];

/** `email_deliveries.status` (§6.5 external consumers). */
export const EMAIL_DELIVERY_STATUSES = ["pending", "sending", "sent", "failed", "suppressed", "unknown"] as const;
export type EmailDeliveryStatus = (typeof EMAIL_DELIVERY_STATUSES)[number];

/** `email_deliveries.recipient_kind`: a user id, or a plain address (guests). */
export const EMAIL_RECIPIENT_KINDS = ["user", "email"] as const;
export type EmailRecipientKind = (typeof EMAIL_RECIPIENT_KINDS)[number];

/** `email_deliveries.template` of a guest's code, the one mail that has no event. */
export const GUEST_CODE_TEMPLATE = "guest_code";

/** The relay gives up after this many claims (§6.4); the event becomes `dead` and raises an alert. */
export const OUTBOX_MAX_ATTEMPTS = 10;
