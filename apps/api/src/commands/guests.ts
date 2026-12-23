/**
 * Guest identities, one per (share link, email), and guest sessions, one per
 * browser that entered the link.
 */
import {
  and,
  emailDeliveries,
  eq,
  generateId,
  gt,
  guestIdentities,
  guestSessions,
  inArray,
  isNull,
  shareLinks,
  type ScopedRepository,
} from "@repo/db";
import { ApiHttpError } from "../lib/errors.js";
import { GUEST_SESSION_SECONDS, guestSessionRequired, hashGuestToken, newGuestToken } from "../lib/guest-cookie.js";
import { checkPasscode, type StoredPasscode } from "../lib/passcode.js";
import { assertLinkOpen } from "./share-links.js";

/** A link admits this many new email addresses an hour. */
export const NEW_GUESTS_PER_LINK_PER_HOUR = 20;

export interface Guest {
  readonly shareLinkId: string;
  readonly email: string;
  readonly name: string;
}

const identityOf = async (tx: ScopedRepository, guest: Guest) => {
  const [identity] = await tx
    .select({ id: guestIdentities.id })
    .from(guestIdentities)
    .where(
      and(
        eq(guestIdentities.shareLinkId, guest.shareLinkId),
        eq(guestIdentities.email, guest.email.toLowerCase()),
      ),
    )
    .limit(1);
  return identity;
};

/** The guest's identity on this link. The first name given stays on it and is shown to nobody. */
export async function guestIdentityFor(tx: ScopedRepository, workspaceId: string, guest: Guest) {
  await tx
    .insert(guestIdentities)
    .values({
      id: generateId(),
      workspaceId,
      shareLinkId: guest.shareLinkId,
      email: guest.email.toLowerCase(),
      displayName: guest.name,
      lastSeenAt: new Date(),
    })
    .onConflictDoNothing();
  return (await identityOf(tx, guest))!;
}

/** What was typed, and what it was checked against before the link was locked. */
export interface CheckedPasscode {
  readonly typed: string;
  readonly checkedHash: string | null;
  /** Replaces an old hash, unless the passcode changed since it was checked. */
  readonly rehash?: StoredPasscode;
}

export const invalidPasscode = () => new ApiHttpError(403, "INVALID_PASSCODE", "Invalid share link passcode.");

/**
 * Share entry: opens a session and returns its raw token, which only the cookie
 * keeps. Nothing here proves the email: verification is bound to the session,
 * never to the identity (D10).
 *
 * Locks: `share_links` FOR UPDATE, then the identity, then inserts the session.
 */
export async function enterShareLink(
  repo: ScopedRepository,
  guest: Guest,
  passcode: CheckedPasscode,
): Promise<{ token: string }> {
  return repo.transaction(async (tx) => {
    const identity = await enterAs(tx, guest, passcode);

    if (passcode.rehash && passcode.checkedHash) {
      // Not a state change: `row_version` stays, so an open edit does not go stale.
      await tx
        .update(shareLinks)
        .set(passcode.rehash)
        .where(and(eq(shareLinks.id, guest.shareLinkId), eq(shareLinks.passcodeHash, passcode.checkedHash)));
    }

    const token = newGuestToken();
    const now = new Date();
    await tx.insert(guestSessions).values({
      id: generateId(),
      workspaceId: repo.workspaceId,
      shareLinkId: guest.shareLinkId,
      guestIdentityId: identity.id,
      displayName: guest.name,
      tokenHash: hashGuestToken(token),
      createdAt: now,
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + GUEST_SESSION_SECONDS * 1000),
    });
    return { token };
  });
}

export interface GuestSession {
  readonly sessionId: string;
  readonly guestId: string;
  /** Typed in this session; the identity may carry the name of whoever used the address first. */
  readonly name: string;
  readonly email: string;
  /** The code was entered in this session (D10). */
  readonly verified: boolean;
}

export interface GuestRef {
  readonly shareLinkId: string;
  readonly sessionId: string;
}

/**
 * The link and the session as they are now, held until the transaction ends:
 * `share_links` FOR SHARE → `guest_identities` (only when asked) →
 * `guest_sessions`. Refuses a link that was revoked or expired, and a session
 * that was ended, since the request was let in.
 */
export async function lockGuestSession(
  tx: ScopedRepository,
  guest: GuestRef,
  strength: "share" | "update",
  { lockIdentity = false } = {},
) {
  const [link] = await tx.select().from(shareLinks).where(eq(shareLinks.id, guest.shareLinkId)).limit(1).for("share");
  assertLinkOpen(link);
  const ofThisLink = and(eq(guestSessions.id, guest.sessionId), eq(guestSessions.shareLinkId, guest.shareLinkId));
  const identities = tx
    .select({ id: guestIdentities.id, email: guestIdentities.email })
    .from(guestIdentities)
    .where(inArray(guestIdentities.id, tx.select({ id: guestSessions.guestIdentityId }).from(guestSessions).where(ofThisLink)))
    .limit(1);
  const [identity] = await (lockIdentity ? identities.for("no key update") : identities);
  const [session] = await tx.select().from(guestSessions).where(ofThisLink).limit(1).for(strength);
  if (!identity || !session || session.revokedAt !== null || session.expiresAt.getTime() <= Date.now()) {
    throw guestSessionRequired();
  }
  return { link: link!, identity, session };
}

/** The live session behind a cookie's token, on this link only. */
export async function findGuestSession(
  repo: ScopedRepository,
  shareLinkId: string,
  token: string,
): Promise<GuestSession | null> {
  const [session] = await repo
    .select({
      sessionId: guestSessions.id,
      guestId: guestIdentities.id,
      name: guestSessions.displayName,
      email: guestIdentities.email,
      verifiedAt: guestSessions.verifiedAt,
    })
    .from(guestSessions)
    .innerJoin(guestIdentities, eq(guestIdentities.id, guestSessions.guestIdentityId))
    .where(
      and(
        eq(guestSessions.tokenHash, hashGuestToken(token)),
        eq(guestSessions.shareLinkId, shareLinkId),
        isNull(guestSessions.revokedAt),
        gt(guestSessions.expiresAt, new Date()),
      ),
    )
    .limit(1);
  if (!session) return null;
  const { verifiedAt, ...guest } = session;
  return { ...guest, verified: verifiedAt !== null };
}

/** The identity of whoever is entering, within the link's hourly cap. */
async function enterAs(tx: ScopedRepository, guest: Guest, passcode: CheckedPasscode) {
  // Entries to one link take turns, so the cap counts them all; and after a revoke
  // that came first nobody gets a session.
  const [link] = await tx.select().from(shareLinks).where(eq(shareLinks.id, guest.shareLinkId)).for("update");
  assertLinkOpen(link);
  // A new passcode ended the sessions there were; this one must not start with the old. Another
  // hash alone says nothing: a second entry at once finds the old hash replaced.
  if (link!.passcodeHash !== null && link!.passcodeHash !== passcode.checkedHash) {
    if (!(await checkPasscode(passcode.typed, { ...link!, passcodeHash: link!.passcodeHash })).ok) throw invalidPasscode();
  }

  const known = await identityOf(tx, guest);
  if (known) {
    await tx
      .update(guestIdentities)
      .set({ lastSeenAt: new Date() })
      .where(eq(guestIdentities.id, known.id));
    return known;
  }

  const recent = await tx
    .select({ id: guestIdentities.id })
    .from(guestIdentities)
    .where(
      and(
        eq(guestIdentities.shareLinkId, guest.shareLinkId),
        gt(guestIdentities.createdAt, new Date(Date.now() - 3_600_000)),
      ),
    )
    .limit(NEW_GUESTS_PER_LINK_PER_HOUR);
  if (recent.length >= NEW_GUESTS_PER_LINK_PER_HOUR) {
    throw new ApiHttpError(
      429,
      "GUEST_LIMIT_REACHED",
      "Too many new people have opened this link. Try again in an hour.",
      { "Retry-After": "3600" },
    );
  }
  return guestIdentityFor(tx, tx.workspaceId, guest);
}

/**
 * "Stop these emails", from a mail to a guest: that address gets no more of them
 * about that share link. Returns false when the mail was not one to a guest.
 * Locks: `share_links` FOR KEY SHARE, which the new row needs anyway, then the identity.
 */
export async function stopGuestEmails(repo: ScopedRepository, deliveryId: string): Promise<boolean> {
  return repo.transaction(async (tx) => {
    const [mail] = await tx
      .select({ email: emailDeliveries.recipient, shareLinkId: emailDeliveries.shareLinkId })
      .from(emailDeliveries)
      .where(and(eq(emailDeliveries.id, deliveryId), eq(emailDeliveries.recipientKind, "email")))
      .limit(1);
    if (!mail?.shareLinkId) return false;
    await tx.select({ id: shareLinks.id }).from(shareLinks).where(eq(shareLinks.id, mail.shareLinkId)).for("key share");
    const emailsStoppedAt = new Date();
    // They may never have opened the link; their own name comes with the session, if they do.
    await tx
      .insert(guestIdentities)
      .values({ id: generateId(), workspaceId: repo.workspaceId, shareLinkId: mail.shareLinkId, email: mail.email, displayName: mail.email, emailsStoppedAt })
      .onConflictDoUpdate({ target: [guestIdentities.shareLinkId, guestIdentities.email], set: { emailsStoppedAt } });
    return true;
  });
}
