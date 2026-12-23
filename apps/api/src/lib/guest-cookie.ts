/** The guest session cookie: one per share link, holding only an opaque token. */
import { createHash, randomBytes } from "node:crypto";
import { ApiHttpError } from "./errors.js";

export const GUEST_SESSION_SECONDS = 7 * 24 * 60 * 60;

export const guestSessionRequired = () =>
  new ApiHttpError(401, "GUEST_SESSION_REQUIRED", "Enter your name and email to review or comment on this share link.");

const cookieName = (shareLinkId: string) => `cs_guest_${shareLinkId}`;

export const newGuestToken = () => randomBytes(32).toString("base64url");

/** What `guest_sessions.token_hash` holds. The token is 256 random bits, so a plain hash is enough. */
export const hashGuestToken = (token: string) => createHash("sha256").update(token).digest("hex");

/**
 * `Path` is the link's own API route, so two links open in two tabs never
 * overwrite or see each other's session.
 */
export function guestCookie(input: {
  shareLinkId: string;
  /** The raw token in the link's URL. */
  shareToken: string;
  token: string;
  secure: boolean;
}): string {
  return [
    `${cookieName(input.shareLinkId)}=${input.token}`,
    `Path=/api/v1/share/${encodeURIComponent(input.shareToken)}`,
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${GUEST_SESSION_SECONDS}`,
    ...(input.secure ? ["Secure"] : []),
  ].join("; ");
}

export function readGuestToken(cookieHeader: string | undefined, shareLinkId: string): string | null {
  const prefix = `${cookieName(shareLinkId)}=`;
  const pair = cookieHeader?.split(";").find((part) => part.trim().startsWith(prefix));
  return pair?.trim().slice(prefix.length) || null;
}
