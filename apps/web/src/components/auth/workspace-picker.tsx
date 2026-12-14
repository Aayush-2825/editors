"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircleIcon,
  ArrowRightIcon,
  Building2Icon,
  LogOutIcon,
  RefreshCwIcon,
} from "lucide-react";
import { isInternalTenantRole, type WorkspaceStatus } from "@repo/shared";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  RoleBadge,
  Spinner,
  StatusBadge,
  type StudioStatusKind,
  toast,
} from "@repo/ui";
import { api, type MeResponse } from "@/lib/api-client";
import { authClient, hasActiveSession } from "@/lib/auth-client";
import { buildWorkspaceOrigin } from "@/lib/tenant";

function toStudioStatus(status: WorkspaceStatus): StudioStatusKind {
  switch (status) {
    case "active":
      return "active";
    case "past_due":
      return "past_due";
    case "read_only":
      return "read_only";
    case "suspended":
      return "suspended";
  }
}

export interface WorkspacePickerProps {
  onNavigateExternal?: (url: string) => void;
}

export function WorkspacePicker({
  onNavigateExternal,
}: WorkspacePickerProps = {}) {
  const router = useRouter();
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
          err instanceof Error
            ? err.message
            : "Could not open workspace. Try again.",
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
          err instanceof Error
            ? err.message
            : "Could not load your workspaces. Try again.",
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
      toast.success("Signed out.");
      router.replace("/sign-in");
    } catch {
      toast.error("Could not sign out. Try again.");
      setSigningOut(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-3 py-4 text-sm text-muted-foreground">
        <Spinner />
        <span>Loading your workspaces...</span>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="flex flex-col gap-4">
        <Alert variant="destructive">
          <AlertCircleIcon />
          <AlertTitle>Could not load workspaces</AlertTitle>
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
        <Button
          type="button"
          variant="outline"
          size="lg"
          onClick={handleRetry}
        >
          <RefreshCwIcon data-icon="inline-start" />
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
      <div className="flex flex-col gap-5">
        <Empty>
          <EmptyHeader>
            <EmptyTitle>No workspace access</EmptyTitle>
            <EmptyDescription>
              You are not a member of any studio workspace yet.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="brand" size="lg" asChild>
              <Link href="/accept-invite">
                Accept invitation
                <ArrowRightIcon data-icon="inline-end" />
              </Link>
            </Button>
          </EmptyContent>
        </Empty>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={signingOut}
          onClick={() => void handleSignOut()}
        >
          <LogOutIcon data-icon="inline-start" />
          Sign out
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {handoffError ? (
        <Alert variant="destructive">
          <AlertCircleIcon />
          <AlertTitle>Could not open workspace</AlertTitle>
          <AlertDescription>{handoffError}</AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-col gap-3">
        {me.memberships.map((membership) => {
          const isOpening = handoffSlug === membership.workspaceSlug;
          return (
            <div
              key={membership.id}
              className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium text-foreground">
                  {membership.workspaceName}
                </p>
                <StatusBadge status={toStudioStatus(membership.workspaceStatus)} />
              </div>

              <div className="flex items-center justify-between gap-3">
                <RoleBadge role={membership.role} />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={handoffSlug !== null || signingOut}
                  onClick={() => void openWorkspace(membership)}
                >
                  {isOpening ? (
                    <>
                      <Spinner data-icon="inline-start" />
                      Opening...
                    </>
                  ) : (
                    <>
                      Open workspace
                      <ArrowRightIcon data-icon="inline-end" />
                    </>
                  )}
                </Button>
              </div>
            </div>
          );
        })}
      </div>

      {me.user.isPlatformAdmin ? (
        <Button variant="brand" size="lg" asChild>
          <Link href="/admin">
            <Building2Icon data-icon="inline-start" />
            Open Platform Admin
          </Link>
        </Button>
      ) : null}

      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={handoffSlug !== null || signingOut}
        onClick={() => void handleSignOut()}
      >
        <LogOutIcon data-icon="inline-start" />
        Sign out
      </Button>
    </div>
  );
}
