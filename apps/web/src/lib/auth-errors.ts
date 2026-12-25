import { safeRedirectPath } from "@repo/shared";

const LINK_ERROR_CODES = new Set([
  "TOKEN_EXPIRED",
  "EXPIRED_TOKEN",
  "INVALID_TOKEN",
  "token_expired",
  "expired_token",
  "invalid_token",
  "new_user_signup_disabled",
  "USER_NOT_FOUND",
  "user_not_found",
  "failed_to_create_session",
  "INVALID_USER",
  "invalid_user",
]);

export type AuthLinkKind = "magic-link" | "verification";

export function isLinkErrorCode(code: string | null | undefined): boolean {
  if (!code) return false;
  return LINK_ERROR_CODES.has(code.trim());
}

/** Where an auth page may send somebody on to; null when what was asked for is not a page here. */
export function sanitizeAuthRedirectPath(raw: string | null | undefined): string | null {
  return safeRedirectPath(raw);
}

/** The same, with the first page in its place. */
export function sanitizeRedirectPath(raw: string | null | undefined): string {
  return safeRedirectPath(raw) ?? "/";
}

export function normalizeAuthLinkKind(
  raw: string | null | undefined,
): AuthLinkKind {
  return raw === "verification" ? "verification" : "magic-link";
}

export function formatAuthLinkError(
  code: string | null | undefined,
  kind: AuthLinkKind = "magic-link",
): string {
  const normalized = code?.trim().toUpperCase();
  const linkNoun =
    kind === "verification" ? "verification link" : "sign-in link";

  if (normalized === "TOKEN_EXPIRED" || normalized === "EXPIRED_TOKEN") {
    return `This ${linkNoun} has expired. Request a new link below.`;
  }
  if (normalized === "INVALID_TOKEN") {
    return `This ${linkNoun} is invalid or has already been used. Request a new link below.`;
  }
  if (normalized === "INVALID_USER") {
    return "This verification link belongs to a different account. Sign out first or request a new link below.";
  }
  if (
    normalized === "USER_NOT_FOUND" ||
    normalized === "NEW_USER_SIGNUP_DISABLED"
  ) {
    return "We could not match this link to an active account. Enter your invited email to request a new link.";
  }
  if (normalized === "FAILED_TO_CREATE_SESSION") {
    return "We could not complete sign-in from this link. Request a new link below.";
  }
  if (normalized === "TOO_MANY_REQUESTS" || normalized === "RATE_LIMIT_EXCEEDED") {
    return "Too many link requests. Wait a moment and try again.";
  }

  return `This ${linkNoun} is invalid or has expired. Request a new link below.`;
}

export function formatSignInError(code: string | null | undefined): string | null {
  if (!code) return null;
  const normalized = code.trim().toUpperCase();

  if (isLinkErrorCode(code)) {
    return formatAuthLinkError(code, "magic-link");
  }
  if (normalized === "TOO_MANY_REQUESTS" || normalized === "RATE_LIMIT_EXCEEDED") {
    return "Too many sign-in attempts. Wait a moment and try again.";
  }
  if (normalized === "ACCESS_DENIED" || normalized === "SOCIAL_AUTH_FAILED") {
    return "Sign-in was canceled or could not be completed. Try again.";
  }

  return "We could not complete sign-in. Try again.";
}

/** What an auth or API error carries that the copy below depends on. */
export interface AuthErrorLike {
  status?: number;
  code?: string;
  /** Seconds, from `Retry-After`, when the client could read it. */
  retryAfterSeconds?: number;
}

/** Plain wording for a wait, rounded up to whole minutes past one minute. */
export function formatRetryAfter(seconds: number | undefined): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return "in a few minutes";
  if (seconds < 60) return `in ${Math.ceil(seconds)} seconds`;
  const minutes = Math.ceil(seconds / 60);
  return `in ${minutes} minute${minutes === 1 ? "" : "s"}`;
}

/**
 * Fixed copy for auth errors (A9). Server messages are never shown as they
 * come: a message that differed for an address with an account, or with an
 * invitation, would tell anyone who typed it.
 */
export function authErrorMessage(error: AuthErrorLike | null | undefined, fallback: string): string {
  if (!error) return fallback;
  if (error.status === 429 || error.code === "RATE_LIMITED") {
    return `Too many attempts. Try again ${formatRetryAfter(error.retryAfterSeconds)}.`;
  }
  switch (error.code) {
    case "INVITE_REQUIRED":
      return "Sign-up needs a valid invitation. Open the link in your invitation email.";
    case "INVALID_NAME":
      return "Use a name of 1 to 100 characters without links or special characters.";
    case "EMAIL_NOT_VERIFIED":
      return "Verify your email first: open the link we sent you. If it has expired, sign in with an emailed code instead.";
    case "AUTH_TEMPORARILY_UNAVAILABLE":
      return "Sign-in is briefly unavailable. Try again in a minute.";
    case "INVALID_EMAIL_OR_PASSWORD":
      return "Invalid email or password.";
    case "INVALID_PASSWORD":
      return "That password is not right.";
    case "INVALID_TOKEN":
      return "This link is invalid or has expired. Request a new one.";
    case "PASSWORD_TOO_SHORT":
      return "Password must be at least 12 characters.";
    default:
      return fallback;
  }
}

/**
 * Fixed copy for the invitation endpoints' 409s (A9.1). The server's message is never shown:
 * which of the invitation 409 codes came back is all the page needs.
 */
export function invitationErrorMessage(error: AuthErrorLike | null | undefined, fallback: string): string {
  switch (error?.code) {
    case "INVITATION_NOT_PENDING":
      return "This invitation was withdrawn or already used. Ask your studio to send a new one.";
    case "ALREADY_WORKSPACE_MEMBER":
      return "This account is already a member of this workspace.";
    case "INVITATION_SEND_CONFLICT":
      return "Another invitation to this address was sent at the same time. Refresh and check the pending list.";
    default:
      return fallback;
  }
}
