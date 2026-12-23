/**
 * The code that proves a guest's address (D10, B6b). It is bound to the session
 * that asked for it: another session of the same address starts from nothing.
 * Locks, both commands: `share_links` FOR SHARE → `guest_identities` (asking
 * only) → `guest_sessions` FOR UPDATE, so two answers or a resend take turns.
 */
import { randomInt } from "node:crypto";
import { and, asc, auditLogs, emailDeliveries, eq, generateId, gt, guestSessions, type ScopedRepository } from "@repo/db";
import { GUEST_CODE_TEMPLATE } from "@repo/shared";
import { ApiHttpError } from "../lib/errors.js";
import { argon2Hash, argon2Matches } from "../lib/passcode.js";
import type { GuestCodeMail } from "../services/email-queue.js";
import { lockGuestSession, type GuestRef } from "./guests.js";
import type { AuditSource } from "./support.js";

export type SendGuestCode = (mail: GuestCodeMail) => Promise<void>;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const CODE_TTL_MS = 10 * MINUTE_MS;
/** Then the code is dead (`guest_sessions_otp_attempts_check`). */
const MAX_ATTEMPTS = 5;
const SENDS_PER_SESSION_PER_DAY = 5;
/** Over every session, so that new sessions give neither more guesses nor more mail to someone else's address. */
const SENDS_PER_ADDRESS_PER_HOUR = 10;

/** Redis that is gone does not refuse, it keeps the call waiting. */
const HAND_OVER_MS = 5_000;

const tooSoon = (retryInMs: number, message = "Too many codes were sent. Try again later.") =>
  new ApiHttpError(429, "CODE_RATE_LIMITED", message, { "Retry-After": String(Math.max(1, Math.ceil(retryInMs / 1000))) });

async function withinTime(work: Promise<void>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("timed out")), ms);
  });
  try {
    await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sends a new code, which replaces the old one. Whether the address has a seat is
 * neither looked at nor told. A verified session needs no other code.
 */
export async function requestGuestCode(
  repo: ScopedRepository,
  input: GuestRef & { readonly workspaceName: string },
  send: SendGuestCode | undefined,
): Promise<void> {
  const code = String(randomInt(1_000_000)).padStart(6, "0");
  // Outside the locks: it is slow on purpose.
  const otpHash = await argon2Hash(code);

  const issued = await repo.transaction(async (tx) => {
    const { identity, session } = await lockGuestSession(tx, input, "update", { lockIdentity: true });
    if (session.verifiedAt !== null) return null;

    const now = Date.now();
    const sinceLast = session.otpLastSentAt === null ? Infinity : now - session.otpLastSentAt.getTime();
    if (sinceLast < MINUTE_MS) throw tooSoon(MINUTE_MS - sinceLast, "A code was sent a moment ago. Try again in a minute.");
    const sends = sinceLast < DAY_MS ? session.otpSends : 0;
    if (sends >= SENDS_PER_SESSION_PER_DAY) throw tooSoon(DAY_MS - sinceLast);
    const recent = await tx
      .select({ at: emailDeliveries.createdAt })
      .from(emailDeliveries)
      .where(
        and(
          eq(emailDeliveries.shareLinkId, input.shareLinkId),
          eq(emailDeliveries.template, GUEST_CODE_TEMPLATE),
          eq(emailDeliveries.recipient, identity.email),
          gt(emailDeliveries.createdAt, new Date(now - HOUR_MS)),
        ),
      )
      .orderBy(asc(emailDeliveries.createdAt))
      .limit(SENDS_PER_ADDRESS_PER_HOUR);
    if (recent.length >= SENDS_PER_ADDRESS_PER_HOUR) throw tooSoon(recent[0]!.at.getTime() + HOUR_MS - now);

    const expiresAt = new Date(now + CODE_TTL_MS);
    await tx
      .update(guestSessions)
      .set({ otpHash, otpExpiresAt: expiresAt, otpAttempts: 0, otpSends: sends + 1, otpLastSentAt: new Date(now) })
      .where(eq(guestSessions.id, session.id));
    // Never the code: this row is read by the registry and by support.
    const deliveryId = generateId();
    await tx.insert(emailDeliveries).values({
      id: deliveryId,
      shareLinkId: input.shareLinkId,
      recipientKind: "email",
      recipient: identity.email,
      template: GUEST_CODE_TEMPLATE,
    });
    const before = { otpSends: session.otpSends, otpLastSentAt: session.otpLastSentAt };
    return { deliveryId, to: identity.email, expiresAt, before };
  });
  if (!issued) return;

  try {
    if (!send) throw new Error("no mail is configured");
    const mail = {
      deliveryId: issued.deliveryId,
      workspaceId: repo.workspaceId,
      workspaceName: input.workspaceName,
      to: issued.to,
      code,
      expiresAt: issued.expiresAt.toISOString(),
    };
    await withinTime(send(mail), HAND_OVER_MS);
  } catch {
    // Nothing went out, so nothing counts and the guest may ask again at once. Without its
    // row a job that arrives after all sends nothing.
    await repo
      .update(guestSessions)
      .set({ otpHash: null, otpExpiresAt: null, ...issued.before })
      .where(and(eq(guestSessions.id, input.sessionId), eq(guestSessions.otpHash, otpHash)));
    await repo.delete(emailDeliveries).where(and(eq(emailDeliveries.id, issued.deliveryId), eq(emailDeliveries.status, "pending")));
    throw new ApiHttpError(503, "MAIL_UNAVAILABLE", "The code could not be sent. Try again in a moment.");
  }
}

type Outcome = "verified" | "invalid" | "locked" | "expired";

/** Checks the code of this session. A wrong one is counted even though the request fails. */
export async function confirmGuestCode(
  repo: ScopedRepository,
  input: GuestRef & { readonly code: string; readonly audit: AuditSource },
): Promise<void> {
  const outcome = await repo.transaction(async (tx): Promise<Outcome> => {
    const { session } = await lockGuestSession(tx, input, "update");
    if (session.verifiedAt !== null) return "verified";
    if (session.otpHash === null) return "expired";
    if (session.otpAttempts >= MAX_ATTEMPTS) return "locked";
    if (session.otpExpiresAt!.getTime() <= Date.now()) return "expired";

    if (!(await argon2Matches(session.otpHash, input.code))) {
      const otpAttempts = session.otpAttempts + 1;
      await tx.update(guestSessions).set({ otpAttempts }).where(eq(guestSessions.id, session.id));
      return otpAttempts >= MAX_ATTEMPTS ? "locked" : "invalid";
    }
    await tx
      .update(guestSessions)
      .set({ verifiedAt: new Date(), otpHash: null, otpExpiresAt: null })
      .where(eq(guestSessions.id, session.id));
    await tx.insert(auditLogs).values({
      id: generateId(),
      actorUserId: null,
      ipAddress: input.audit.ipAddress ?? null,
      userAgent: input.audit.userAgent ?? null,
      action: "guest.verified",
      targetType: "guest",
      targetId: session.guestIdentityId,
      metadata: { shareLinkId: session.shareLinkId, actor: { kind: "guest", id: session.guestIdentityId } },
    });
    return "verified";
  });

  const used = "That code no longer works. Send a new one.";
  if (outcome === "invalid") throw new ApiHttpError(422, "CODE_INVALID", "That code is not right. Check the email and try again.");
  if (outcome === "expired") throw new ApiHttpError(410, "CODE_EXPIRED", used);
  if (outcome === "locked") throw new ApiHttpError(429, "CODE_LOCKED", used);
}
