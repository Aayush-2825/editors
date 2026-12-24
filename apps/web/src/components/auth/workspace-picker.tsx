"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { isInternalTenantRole } from "@repo/shared";
import { authAction, AuthNotice } from "@/components/auth/auth-parts";
import { WORKSPACE_STATUS } from "@/components/platform/status";
import { Button, flatButtonVariants } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { StatusLabel } from "@/components/ui/status-label";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { roleLabel } from "@/lib/role-label";
import { api, type MeResponse } from "@/lib/api-client";
import { authClient, hasActiveSession } from "@/lib/auth-client";
import { buildWorkspaceOrigin } from "@/lib/tenant";
import { errorCopy } from "@/lib/reason-copy";

export interface WorkspacePickerProps {
  onNavigateExternal?: (url: string) => void;
}

export function WorkspacePicker({
  onNavigateExternal,
}: WorkspacePickerProps = {}) {
  const router = useRouter();
  const { push } = useToast();
  const routerRef = React.useRef(router);

  React.useEffect(() => {
    routerRef.current = router;
  }, [router]);

  const [loading, setLoading] = React.useState(true);
  const [reloadKey, setReloadKey] = React.useState(0);
  const [me, setMe] = React.useState<MeResponse | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [handoffSlug, setHandoffSlug] = React.useState<string | null>(null);
  const [handoffError, setHandoffError] = React.useState<string | null>(null);
  const [signingOut, setSigningOut] = React.useState(false);

  const navigateExternal = React.useCallback(
    (url: string) => {
      if (onNavigateExternal) {
        onNavigateExternal(url);
        return;
      }
      window.location.assign(url);
    },
    [onNavigateExternal],
  );

  const openWorkspace = React.useCallback(
    async (membership: MeResponse["memberships"][number]) => {
      setHandoffError(null);
      setHandoffSlug(membership.workspaceSlug);
      const destPath = isInternalTenantRole(membership.role) ? "/" : "/portal";
      const targetOrigin = buildWorkspaceOrigin(
        membership.workspaceSlug,
        window.location.origin,
      );

      try {
        const { token } = await api.createAuthHandoff(
          membership.workspaceSlug,
          destPath,
        );
        navigateExternal(
          `${targetOrigin}/api/v1/auth/handoff/consume?token=${encodeURIComponent(token)}`,
        );
      } catch (err) {
        setHandoffSlug(null);
        setHandoffError(
          errorCopy(err, "Could not open workspace. Try again."),
        );
      }
    },
    [navigateExternal],
  );

  React.useEffect(() => {
    let active = true;

    async function load() {
      try {
        const signedIn = await hasActiveSession();
        if (!active) return;
        if (!signedIn) {
          routerRef.current.replace("/sign-in?redirect=%2Fauth%2Fworkspaces");
          return;
        }

        const data = await api.getMe();
        if (!active) return;
        setMe(data);

        if (data.user.isPlatformAdmin && data.memberships.length === 0) {
          routerRef.current.replace("/admin");
          return;
        }

        if (!data.user.isPlatformAdmin && data.memberships.length === 1) {
          const only = data.memberships[0];
          if (only) {
            setLoading(false);
            await openWorkspace(only);
            return;
          }
        }
      } catch (err) {
        if (!active) return;
        setLoadError(
          errorCopy(err, "Could not load your workspaces. Try again."),
        );
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }

    void load();
    return () => {
      active = false;
    };
  }, [openWorkspace, reloadKey]);

  const handleRetry = () => {
    setLoading(true);
    setLoadError(null);
    setHandoffError(null);
    setReloadKey((prev) => prev + 1);
  };

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await authClient.signOut();
      push({ message: "Signed out.", tone: "success" });
      router.replace("/sign-in");
    } catch {
      push({ message: "Could not sign out. Try again.", tone: "urgent" });
      setSigningOut(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-3 py-4 text-body-sm text-fg-secondary">
        <Spinner />
        <span>Loading your workspaces...</span>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="flex flex-col gap-4">
        <AuthNotice tone="urgent" title="Could not load workspaces">
          {loadError}
        </AuthNotice>
        <Button flat className={authAction} onClick={handleRetry}>
          Try again
        </Button>
      </div>
    );
  }

  if (!me) {
    return null;
  }

  if (me.memberships.length === 0 && !me.user.isPlatformAdmin) {
    return (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <p className="font-semibold text-fg-strong">No workspace access</p>
          <p className="text-body-sm text-fg-secondary">
            You are not a member of any studio workspace yet. Ask your studio&apos;s owner or project manager for an
            invitation, then open the link in that email.
          </p>
        </div>
        <Button flat className={authAction} loading={signingOut} onClick={() => void handleSignOut()}>
          Sign out
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {handoffError ? (
        <AuthNotice tone="urgent" title="Could not open workspace">
          {handoffError}
        </AuthNotice>
      ) : null}

      <ul aria-label="Workspaces" className="divide-y divide-subtle">
        {me.memberships.map((membership) => (
          <li key={membership.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <span className="flex min-w-0 flex-col gap-1">
              <span className="font-semibold break-words text-fg-strong">{membership.workspaceName}</span>
              <span className="flex items-center gap-3 text-caption text-fg-secondary">
                {roleLabel(membership.role)}
                <StatusLabel {...WORKSPACE_STATUS[membership.workspaceStatus]} />
              </span>
            </span>
            <Button flat
              className="pointer-coarse:min-h-11"
              aria-label={`Open workspace ${membership.workspaceName}`}
              loading={handoffSlug === membership.workspaceSlug}
              inert={handoffSlug !== null || signingOut}
              onClick={() => void openWorkspace(membership)}
            >
              Open workspace
            </Button>
          </li>
        ))}
      </ul>

      {me.user.isPlatformAdmin ? (
        <Link href="/admin" className={cn(flatButtonVariants({ variant: "primary" }), authAction)}>
          Open Platform Admin
        </Link>
      ) : null}

      <Button flat variant="ghost" className={authAction} inert={handoffSlug !== null} loading={signingOut} onClick={() => void handleSignOut()}>
        Sign out
      </Button>
    </div>
  );
}
