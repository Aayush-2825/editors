import {
  canInviteRole,
  canUpdateMemberRole,
  type TenantRole,
  type WorkspaceRole,
  type WorkspaceStatus,
} from "@repo/shared";
import {
  emailOTPClient,
  lastLoginMethodClient,
  magicLinkClient,
  organizationClient,
  twoFactorClient,
} from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

export interface AuthClientConfig {
  apiUrl: string;
  rootDomain?: string;
  onTwoFactorRedirect?: () => void;
  /** Runs when a request that can change who is signed in succeeds, before its caller resumes. */
  onSessionChange?: () => void;
}

const SESSION_CHANGING_PATH =
  /\/(sign-in|sign-up|sign-out|two-factor\/verify[a-z-]*|verify-email|email-otp\/verify-email|magic-link\/verify|revoke-session|revoke-sessions|delete-user|organization\/set-active)(\/|$)/;

export interface ClientSessionContext {
  userId: string;
  workspaceId: string | null;
  workspaceSlug: string | null;
  workspaceStatus: WorkspaceStatus | null;
  role: WorkspaceRole | null;
  isPlatformAdmin: boolean;
  clientId: string | null;
}

/**
 * Browser-safe Better Auth React client with Organization, Two-Factor,
 * Magic Link, Email OTP, and Last Login Method plugins.
 */
export function createWorkspaceAuthClient(config: AuthClientConfig) {
  return createAuthClient({
    baseURL: config.apiUrl,
    fetchOptions: {
      credentials: "include",
      onSuccess: (context) => {
        if (SESSION_CHANGING_PATH.test(new URL(context.request.url, config.apiUrl).pathname)) {
          config.onSessionChange?.();
        }
      },
    },
    plugins: [
      organizationClient(),
      twoFactorClient({
        onTwoFactorRedirect: config.onTwoFactorRedirect,
      }),
      lastLoginMethodClient(),
      magicLinkClient(),
      emailOTPClient(),
    ],
  });
}

export type WorkspaceAuthClient = ReturnType<typeof createWorkspaceAuthClient>;

/**
 * UI-only helper to determine which roles the current actor can invite in UI selectors.
 */
export function canClientInviteRoleHint(
  inviterRole: WorkspaceRole | null | undefined,
  targetRole: TenantRole,
): boolean {
  return canInviteRole(inviterRole ?? null, targetRole);
}

/**
 * UI-only helper to determine whether the current actor can update a member's role.
 */
export function canClientUpdateRoleHint(
  actorRole: WorkspaceRole | null | undefined,
  targetCurrentRole: TenantRole,
  targetNextRole: TenantRole,
): boolean {
  return canUpdateMemberRole(
    actorRole ?? null,
    targetCurrentRole,
    targetNextRole,
  );
}
