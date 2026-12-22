/**
 * Guest identities, one per (share link, email), and guest sessions, one per
 * browser that entered the link.
 */
import {
  and,
  eq,
  generateId,
  gt,
  guestIdentities,
  guestSessions,
  isNull,
  shareLinks,
  type ScopedRepository,
} from "@repo/db";
import { ApiHttpError } from "../lib/errors.js";
import { GUEST_SESSION_SECONDS, hashGuestToken, newGuestToken } from "../lib/guest-cookie.js";
import type { StoredPasscode } from "../lib/passcode.js";

/** A link admits this many new email addresses an hour. */
export const NEW_GUESTS_PER_LINK_PER_HOUR = 20;

export interface Guest {
  readonly shareLinkId: string;
  readonly email: string;
  readonly name: string;
}

const identityOf = async (tx: ScopedRepository, guest: Guest) => {
  const [identity] = await tx
    .select({ id: guestIdentities.id, name: guestIdentities.displayName })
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

/** The guest's identity on this link; the first name given stays on it. */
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

/** Replaces an old passcode hash, unless the passcode changed since it was checked. */
export interface PasscodeRehash {
  readonly checkedHash: string;
  readonly replacement: StoredPasscode;
}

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
  rehash?: PasscodeRehash,
): Promise<{ token: string }> {
  return repo.transaction(async (tx) => {
    const identity = await enterAs(tx, guest);

    if (rehash) {
      // Not a state change: `row_version` stays, so an open edit does not go stale.
      await tx
        .update(shareLinks)
        .set(rehash.replacement)
        .where(and(eq(shareLinks.id, guest.shareLinkId), eq(shareLinks.passcodeHash, rehash.checkedHash)));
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
  readonly guestId: string;
  /** Typed in this session; the identity may carry the name of whoever used the address first. */
  readonly name: string;
  readonly email: string;
}

/** The live session behind a cookie's token, on this link only. */
export async function findGuestSession(
  repo: ScopedRepository,
  shareLinkId: string,
  token: string,
): Promise<GuestSession | null> {
  const [session] = await repo
    .select({ guestId: guestIdentities.id, name: guestSessions.displayName, email: guestIdentities.email })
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
  return session ?? null;
}

/** The identity of whoever is entering, within the link's hourly cap. */
async function enterAs(tx: ScopedRepository, guest: Guest) {
  // Entries to one link take turns, so the cap counts them all.
  await tx
    .select({ id: shareLinks.id })
    .from(shareLinks)
    .where(eq(shareLinks.id, guest.shareLinkId))
    .for("update");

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
