"use client";

import { createWorkspaceAuthClient } from "@repo/auth-client";
import { forgetAudience } from "./review-audience";

export function getApiBaseUrl(): string {
  if (typeof window !== "undefined") {
    return window.location.origin;
  }
  return process.env.API_URL ?? process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:4000";
}

export function getRootDomain(): string {
  return process.env.NEXT_PUBLIC_ROOT_DOMAIN ?? "localhost";
}

export const authClient = createWorkspaceAuthClient({
  apiUrl: getApiBaseUrl(),
  rootDomain: getRootDomain(),
});

// Fires after a sign-in or sign-out in this tab.
authClient.$store?.listen("$sessionSignal", forgetAudience);

/**
 * Checks `/api/auth/get-session` (returns HTTP 200 with null when signed out)
 * before issuing protected `/api/v1/*` requests so signed-out visitors
 * never trigger spurious 401 console errors.
 */
export async function hasActiveSession(): Promise<boolean> {
  try {
    const res = await authClient.getSession();
    const data = res.data as { user?: { id?: string } } | null | undefined;
    return Boolean(data?.user?.id);
  } catch {
    return false;
  }
}
