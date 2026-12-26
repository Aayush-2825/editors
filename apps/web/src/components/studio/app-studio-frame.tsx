"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { usePathname } from "next/navigation";
import type { WorkspaceRole } from "@repo/shared";
import { canManageBilling } from "@repo/shared";
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  type StudioBreadcrumb,
  type StudioNotificationItem,
  type StudioStatusKind,
  type StudioUserInfo,
  toast,
} from "@repo/ui";
import { api, type MeResponse } from "@/lib/api-client";
import { authClient, hasActiveSession } from "@/lib/auth-client";
import { useWorkspaceSession } from "@/components/providers";
import { useWorkspaceNotifications } from "@/components/notifications/notification-provider";
import { workspaceStateBanner } from "@/components/studio/workspace-state-banner";
import { AppShell } from "@/components/shell/app-shell";
import { ContextPanel } from "@/components/shell/context-panel";
import type { SidebarContent } from "@/components/shell/sidebar";
import type { ShellNavItem, ShellWorkspaceOption } from "@/components/shell/types";
import {
  NAV_FLAGS,
  isNavActive,
  visibleNavEntries,
  visibleNewEntries,
} from "@/lib/nav-registry";
import { openWorkspaceWithSession } from "@/lib/auth-handoff";
import { taskHref } from "@/lib/hierarchy";
import { buildControlPlaneOrigin, buildWorkspaceOrigin } from "@/lib/tenant";

export interface AppStudioFrameMembership {
  id: string;
  workspaceName: string;
  workspaceSlug: string;
  role: WorkspaceRole;
}

export interface AppStudioFrameProps {
  /** Settings pages pass `comfortable` (DESIGN_SYSTEM 2.7). */
  density?: "compact" | "comfortable";
  mode: "control-plane" | "tenant";
  workspaceName: string;
  workspaceStatus?: StudioStatusKind;
  pageTitle?: string;
  breadcrumbs?: StudioBreadcrumb[];
  memberships?: AppStudioFrameMembership[];
  user?: StudioUserInfo | null;
  isPlatformAdmin?: boolean;
  /** Kept for callers that still pass it. The Inbox rail icon carries the unread badge now. */
  notifications?: StudioNotificationItem[];
  headerActions?: React.ReactNode;
  sidebar?: SidebarContent;
  inspector?: React.ReactNode;
  /** Lets go of what the inspector shows. Below 1280px closing the panel does that. */
  onInspectorClose?: () => void;
  children: React.ReactNode;
}


/**
 * The staff App shell wrapper: resolves session, role and `_perm` into the
 * registry-driven rail, and keeps the workspace search dialog (Cmd+K).
 */
export function AppStudioFrame({
  mode,
  workspaceName,
  workspaceStatus,
  pageTitle,
  breadcrumbs = [],
  memberships: propMemberships,
  user,
  isPlatformAdmin = false,
  headerActions,
  sidebar,
  inspector,
  onInspectorClose,
  density,
  children,
}: AppStudioFrameProps) {
  const pathname = usePathname();
  const router = useRouter();
  const sessionCtx = useWorkspaceSession();
  const [fetchedMemberships, setFetchedMemberships] = React.useState<
    MeResponse["memberships"]
  >([]);
  const [searchOpen, setSearchOpen] = React.useState(false);
  const [searchQuery, setSearchQuery] = React.useState("");
  const [searchResults, setSearchResults] = React.useState<Awaited<
    ReturnType<typeof api.searchWorkspace>
  > | null>(null);
  const { unreadCount } = useWorkspaceNotifications();

  const effectiveWorkspaceName =
    mode === "tenant" &&
    (!workspaceName ||
      workspaceName === "Studio" ||
      workspaceName === "Codec Studio")
      ? (sessionCtx?.currentWorkspace?.workspace.name ?? workspaceName)
      : workspaceName;
  const effectiveWorkspaceStatus =
    sessionCtx?.currentWorkspace?.workspace.status ?? workspaceStatus;
  const effectiveUser =
    user ??
    (mode === "tenant" && sessionCtx?.currentWorkspace
      ? {
          name: sessionCtx.currentWorkspace.actor.name,
          email: sessionCtx.currentWorkspace.actor.email,
          role: sessionCtx.currentWorkspace.actor.role ?? undefined,
        }
      : sessionCtx?.me
        ? {
            name: sessionCtx.me.user.name,
            email: sessionCtx.me.user.email,
            role: sessionCtx.me.user.isPlatformAdmin
              ? ("platform_admin" as const)
              : undefined,
          }
        : null);
  const effectiveIsPlatformAdmin =
    isPlatformAdmin ||
    Boolean(
      sessionCtx?.currentWorkspace?.actor.isPlatformAdmin ||
        sessionCtx?.me?.user.isPlatformAdmin,
    );

  React.useEffect(() => {
    if (!effectiveUser || propMemberships !== undefined || sessionCtx?.me) {
      return;
    }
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
  }, [effectiveUser, propMemberships, sessionCtx?.me]);

  const memberships =
    propMemberships ?? sessionCtx?.me?.memberships ?? fetchedMemberships;

  const role: WorkspaceRole | null = effectiveUser?.role ?? null;
  // Tenant navigation is what the server allows (section 5.10). A read-only lock
  // still lets these pages be read, so they stay listed.
  const actions = sessionCtx?.currentWorkspace?._perm?.actions ?? [];

  const items: ShellNavItem[] =
    mode === "control-plane"
      ? controlPlaneItems(pathname, {
          showAdmin: effectiveIsPlatformAdmin || role === "platform_admin",
          showBilling: canManageBilling(role),
        })
      : visibleNavEntries(role === "platform_admin" ? null : role, {
          actions,
          flags: { ...NAV_FLAGS },
        }).map((entry) => ({
          id: entry.id,
          label: entry.label,
          shortLabel: entry.shortLabel,
          href: entry.href,
          icon: entry.icon,
          active: isNavActive(entry, pathname),
          section: entry.section,
          shortcut: entry.shortcut,
          tab: entry.tab,
          badge: entry.badge === "inbox" ? unreadCount : undefined,
        }));

  const workspaceOptions: ShellWorkspaceOption[] = memberships.map((m) => ({
    id: m.id,
    name: m.workspaceName,
    active: m.workspaceName === effectiveWorkspaceName,
    onSelect: async () => {
      const targetOrigin = buildWorkspaceOrigin(m.workspaceSlug, window.location.origin);
      const destPath = m.role === "client_reviewer" ? "/portal" : "/";
      try {
        await openWorkspaceWithSession(m.workspaceSlug, destPath);
      } catch {
        window.location.href = `${targetOrigin}${destPath}`;
      }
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

  const crumbs = breadcrumbs.length
    ? breadcrumbs
    : pageTitle
      ? [{ label: pageTitle }]
      : [];

  const openSearch = React.useCallback(() => setSearchOpen(true), []);
  const canSearch = mode === "tenant" && Boolean(effectiveUser);

  const links = [
    ...(effectiveUser
      ? [
          { label: "Security", href: "/settings/security" },
          ...(mode === "tenant"
            ? [{ label: "Notification settings", href: "/settings/notifications" }]
            : []),
        ]
      : []),
  ];

  const controlPlane = mode === "control-plane";
  const resolvedBanner =
    controlPlane
      ? undefined
      : workspaceStateBanner({
          status: effectiveWorkspaceStatus,
          isOwner: actions.includes("view_billing"),
          lockSource: sessionCtx?.currentWorkspace?.workspace.lockSource,
        });

  return (
    <AppShell
      density={density}
      brand={controlPlane ? "Codec Studio" : effectiveWorkspaceName}
      items={items}
      newEntries={controlPlane ? [] : visibleNewEntries(actions)}
      breadcrumbs={crumbs}
      // Stored in the browser, so an id and never an email address.
      pinKey={sessionCtx?.currentWorkspace?.actor.userId ?? sessionCtx?.me?.user.id ?? "anonymous"}
      onSearch={canSearch ? openSearch : undefined}
      menu={
        effectiveUser
          ? {
              user: effectiveUser,
              workspaces: workspaceOptions,
              links: [
                ...(mode === "tenant"
                  ? [{ label: "All studios", href: buildControlPlaneOrigin(typeof window === "undefined" ? "" : window.location.origin) + "/" }]
                  : []),
                ...links,
              ],
              onSignOut: () => void handleSignOut(),
            }
          : null
      }
      headerActions={headerActions}
      sidebar={sidebar}
      banner={resolvedBanner}
      contextPanel={
        inspector ? (
          <ContextPanel title="Details" onDismiss={onInspectorClose}>
            {inspector}
          </ContextPanel>
        ) : undefined
      }
    >
      {children}
      <Dialog open={searchOpen} onOpenChange={setSearchOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Search {workspaceName}</DialogTitle>
          </DialogHeader>
          <form
            className="flex gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!searchQuery.trim()) return;
              try {
                const res = await api.searchWorkspace(searchQuery.trim());
                setSearchResults(res);
              } catch {
                toast.error("Search failed.");
              }
            }}
          >
            <Input
              aria-label={`Search ${workspaceName}`}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search projects, tasks, videos, messages..."
            />
            <Button type="submit" variant="brand">
              Search
            </Button>
          </form>
          {searchResults ? (
            <div className="max-h-72 space-y-3 overflow-y-auto text-body-sm">
              {searchResults.projects.length > 0 ? (
                <div className="space-y-1">
                  <p className="font-medium text-muted-foreground">Projects</p>
                  {searchResults.projects.map((p) => (
                    <Link
                      key={p.id}
                      href={`/projects/${encodeURIComponent(p.id)}`}
                      onClick={() => setSearchOpen(false)}
                      className="block rounded-tile bg-raised px-3 py-2 text-foreground hover:bg-muted"
                    >
                      {p.name}
                    </Link>
                  ))}
                </div>
              ) : null}
              {searchResults.tasks.length > 0 ? (
                <div className="space-y-1">
                  <p className="font-medium text-muted-foreground">Tasks</p>
                  {searchResults.tasks.map((t) => (
                    <Link
                      key={t.id}
                      href={taskHref(t.projectId, t.id)}
                      onClick={() => setSearchOpen(false)}
                      className="block rounded-tile bg-raised px-3 py-2 text-foreground hover:bg-muted"
                    >
                      {t.title}
                    </Link>
                  ))}
                </div>
              ) : null}
              {searchResults.messages.length > 0 ? (
                <div className="space-y-1">
                  <p className="font-medium text-muted-foreground">Messages</p>
                  {searchResults.messages.map((m) => (
                    <Link
                      key={m.id}
                      href={`/chat?channelId=${encodeURIComponent(m.channelId)}`}
                      onClick={() => setSearchOpen(false)}
                      className="block truncate rounded-tile bg-raised px-3 py-2 text-foreground hover:bg-muted"
                    >
                      {m.body}
                    </Link>
                  ))}
                </div>
              ) : null}
              {searchResults.projects.length === 0 &&
              searchResults.tasks.length === 0 &&
              searchResults.videos.length === 0 &&
              searchResults.messages.length === 0 ? (
                <p className="py-4 text-center text-muted-foreground">
                  No matching results found.
                </p>
              ) : null}
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}

function controlPlaneItems(
  pathname: string,
  opts: { showAdmin: boolean; showBilling: boolean },
): ShellNavItem[] {
  const items: ShellNavItem[] = [
    {
      id: "overview",
      label: "Studios",
      shortLabel: "Studios",
      href: "/",
      icon: "home",
      active: pathname === "/",
      section: "primary",
      tab: true,
    },
  ];
  if (opts.showAdmin) {
    items.push({
      id: "admin",
      label: "Admin",
      shortLabel: "Admin",
      href: "/admin",
      icon: "team",
      active: pathname.startsWith("/admin"),
      section: "primary",
      tab: true,
    });
  }
  if (opts.showBilling) {
    items.push({
      id: "billing",
      label: "Billing",
      shortLabel: "Billing",
      href: "/settings/billing",
      icon: "billing",
      active: pathname.startsWith("/settings/billing"),
      section: "utility",
    });
  }
  items.push({
    id: "settings",
    label: "Settings",
    shortLabel: "Settings",
    href: "/settings/security",
    icon: "settings",
    active: pathname.startsWith("/settings") && !pathname.startsWith("/settings/billing"),
    section: "utility",
  });
  return items;
}
