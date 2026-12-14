/** Guest identities: one per (share link, email), created when the guest enters the link. */
import {
  and,
  eq,
  generateId,
  gt,
  guestIdentities,
  shareLinks,
  type ScopedRepository,
} from "@repo/db";
import { ApiHttpError } from "../lib/errors.js";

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

/**
 * Share entry. Nothing here proves the email: verification is bound to the
 * guest's session, never to this row (D10).
 */
export async function enterShareLink(repo: ScopedRepository, guest: Guest) {
  return repo.transaction(async (tx) => {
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
    return guestIdentityFor(tx, repo.workspaceId, guest);
  });
}
