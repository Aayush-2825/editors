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
}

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
 * UI-only role gating helper for conditionally rendering frontend surfaces.
 * Never rely on client checks for security; `@repo/auth` enforces RBAC server-side.
 */
export function hasClientRoleHint(
  role: WorkspaceRole | null | undefined,
  allowed: readonly WorkspaceRole[],
): boolean {
  if (!role) return false;
  return allowed.includes(role);
}

/**
 * UI-only helper to determine which roles the current actor can invite in UI selectors.
 */
export function canClientInviteRoleHint(
  inviterRole: WorkspaceRole | null | undefined,
  targetRole: TenantRole,
  isPlatformAdmin = false,
): boolean {
  return canInviteRole(inviterRole ?? null, targetRole, isPlatformAdmin);
}

/**
 * UI-only helper to determine whether the current actor can update a member's role.
 */
export function canClientUpdateRoleHint(
  actorRole: WorkspaceRole | null | undefined,
  targetCurrentRole: TenantRole,
  targetNextRole: TenantRole,
  isPlatformAdmin = false,
): boolean {
  return canUpdateMemberRole(
    actorRole ?? null,
    targetCurrentRole,
    targetNextRole,
    isPlatformAdmin,
  );
}
