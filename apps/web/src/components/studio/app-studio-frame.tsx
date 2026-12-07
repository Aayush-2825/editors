"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Building2Icon,
  FolderKanbanIcon,
  HomeIcon,
  ShieldCheckIcon,
  UsersIcon,
  WalletIcon,
} from "lucide-react";
import { canViewPayouts, type WorkspaceRole } from "@repo/shared";
import { hasClientRoleHint } from "@repo/auth-client";
import {
  StudioShell,
  type StudioBreadcrumb,
  type StudioNavItem,
  type StudioNotificationItem,
  type StudioStatusKind,
  type StudioUserInfo,
  type StudioWorkspaceOption,
  toast,
} from "@repo/ui";
import { api, type MeResponse } from "@/lib/api-client";
import { authClient, hasActiveSession } from "@/lib/auth-client";
import { buildControlPlaneOrigin, buildWorkspaceOrigin } from "@/lib/tenant";

export interface AppStudioFrameMembership {
  id: string;
  workspaceName: string;
  workspaceSlug: string;
  role: WorkspaceRole;
}

export interface AppStudioFrameProps {
  mode: "control-plane" | "tenant";
  workspaceName: string;
  workspaceStatus?: StudioStatusKind;
  pageTitle?: string;
  breadcrumbs?: StudioBreadcrumb[];
  memberships?: AppStudioFrameMembership[];
  user?: StudioUserInfo | null;
  isPlatformAdmin?: boolean;
  notifications?: StudioNotificationItem[];
  headerActions?: React.ReactNode;
  inspector?: React.ReactNode;
  banner?: React.ReactNode;
  children: React.ReactNode;
}

export function AppStudioFrame({
  mode,
  workspaceName,
  workspaceStatus,
  pageTitle,
  breadcrumbs = [],
  memberships: propMemberships,
  user,
  isPlatformAdmin = false,
  notifications = [],
  headerActions,
  inspector,
  banner,
  children,
}: AppStudioFrameProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [fetchedMemberships, setFetchedMemberships] = React.useState<
    MeResponse["memberships"]
  >([]);

  React.useEffect(() => {
    if (!user || propMemberships !== undefined) return;
    let active = true;
    hasActiveSession()
      .then((signedIn) => {
        if (!signedIn || !active) return null;
        return api.getMe();
      })
      .then((res) => {
        if (!active || !res) return;
        setFetchedMemberships(res.memberships);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [user, propMemberships]);

  const memberships = propMemberships ?? fetchedMemberships;

  const role: WorkspaceRole | null = user?.role ?? null;
  const canManageTeam = hasClientRoleHint(role, [
    "platform_admin",
    "agency_owner",
    "project_manager",
  ]);

  const navItems: StudioNavItem[] =
    mode === "control-plane"
      ? [
          {
            id: "overview",
            label: "Studios",
            shortLabel: "Studios",
            href: "/",
            icon: HomeIcon,
            active: pathname === "/",
          },
          {
            id: "admin",
            label: "Admin",
            shortLabel: "Admin",
            href: "/admin",
            icon: Building2Icon,
            active: pathname.startsWith("/admin"),
          },
          {
            id: "security",
            label: "Security",
            shortLabel: "Security",
            href: "/settings/security",
            icon: ShieldCheckIcon,
            active: pathname.startsWith("/settings"),
            section: "utility",
          },
        ]
      : [
          {
            id: "home",
            label: "Studio Home",
            shortLabel: "Home",
            href: "/",
            icon: HomeIcon,
            active: pathname === "/",
          },
          {
            id: "projects",
            label: "Projects",
            shortLabel: "Projects",
            href: "/projects",
            icon: FolderKanbanIcon,
            active: pathname.startsWith("/projects"),
          },
          ...(canViewPayouts(role)
            ? [
                {
                  id: "payouts",
                  label: "Payouts & Tips",
                  shortLabel: "Payouts",
                  href: "/payouts",
                  icon: WalletIcon,
                  active: pathname.startsWith("/payouts"),
                } satisfies StudioNavItem,
              ]
            : []),
          ...(canManageTeam
            ? [
                {
                  id: "team",
                  label: "Team & Clients",
                  shortLabel: "Team",
                  href: "/team",
                  icon: UsersIcon,
                  active: pathname.startsWith("/team"),
                } satisfies StudioNavItem,
              ]
            : []),
          {
            id: "security",
            label: "Security",
            shortLabel: "Security",
            href: "/settings/security",
            icon: ShieldCheckIcon,
            active: pathname.startsWith("/settings"),
            section: "utility",
          },
          ...(isPlatformAdmin || role === "platform_admin"
            ? [
                {
                  id: "platform-admin",
                  label: "Platform Admin",
                  shortLabel: "Admin",
                  href: "/admin",
                  icon: Building2Icon,
                  active: pathname.startsWith("/admin"),
                  section: "utility" as const,
                } satisfies StudioNavItem,
              ]
            : []),
        ];

  const workspaceOptions: StudioWorkspaceOption[] = memberships.map((m) => ({
    id: m.id,
    name: m.workspaceName,
    slug: m.workspaceSlug,
    active: m.workspaceName === workspaceName,
    onSelect: () => {
      const targetOrigin = buildWorkspaceOrigin(
        m.workspaceSlug,
        window.location.origin,
      );
      const destPath = m.role === "client_reviewer" ? "/portal" : "/";
      window.location.href = `${targetOrigin}${destPath}`;
    },
  }));

  const handleSignOut = async () => {
    try {
      await authClient.signOut();
      toast.success("Signed out.");
      router.push("/sign-in");
      router.refresh();
    } catch {
      toast.error("Could not sign out. Try again.");
    }
  };

  return (
    <StudioShell
      workspaceName={workspaceName}
      workspaceStatus={workspaceStatus}
      pageTitle={pageTitle}
      navItems={navItems}
      breadcrumbs={breadcrumbs}
      user={user}
      workspaceOptions={workspaceOptions}
      onSwitchControlPlane={
        mode === "tenant"
          ? () => {
              window.location.href = `${buildControlPlaneOrigin(window.location.origin)}/`;
            }
          : undefined
      }
      notifications={notifications}
      headerActions={headerActions}
      inspector={inspector}
      banner={banner}
      onSignOut={user ? () => void handleSignOut() : undefined}
      onNavigateSecurity={
        user ? () => router.push("/settings/security") : undefined
      }
      renderLink={({ href, className, children: linkChildren, ...rest }) => (
        <Link href={href} className={className} {...rest}>
          {linkChildren}
        </Link>
      )}
    >
      {children}
    </StudioShell>
  );
}
