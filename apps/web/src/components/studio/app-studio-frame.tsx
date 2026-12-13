"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  BookOpenIcon,
  Building2Icon,
  ClapperboardIcon,
  CreditCardIcon,
  FileTextIcon,
  FolderKanbanIcon,
  HomeIcon,
  LayersIcon,
  MessageSquareIcon,
  SearchIcon,
  ShieldCheckIcon,
  UsersIcon,
  WalletIcon,
} from "lucide-react";
import {
  canAccessScriptsArea,
  canAccessWorkspaceChat,
  canManageBilling,
  canViewPayouts,
  type WorkspaceRole,
} from "@repo/shared";
import { hasClientRoleHint } from "@repo/auth-client";
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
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
import { useWorkspaceSession } from "@/components/providers";
import { QuickChatDrawer } from "@/components/chat/quick-chat-drawer";
import { useWorkspaceNotifications } from "@/components/notifications/notification-provider";
import { buildControlPlaneOrigin, buildWorkspaceOrigin } from "@/lib/tenant";

function formatRelativeTime(value: string | null): string | undefined {
  if (!value) return undefined;
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) return undefined;
  const diffMs = Date.now() - timestamp;
  const minutes = Math.round(diffMs / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(timestamp).toLocaleDateString();
}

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
  notifications: propNotifications = [],
  headerActions,
  inspector,
  banner,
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
  const [quickChatOpen, setQuickChatOpen] = React.useState(false);
  const {
    notifications: workspaceNotifications,
    markRead: markNotificationRead,
    markAllRead: markAllNotificationsRead,
  } = useWorkspaceNotifications();

  const notificationItems: StudioNotificationItem[] = React.useMemo(() => {
    if (propNotifications.length > 0) return propNotifications;
    return workspaceNotifications.map((note) => ({
      id: note.id,
      title: note.title,
      detail: note.body,
      time: formatRelativeTime(note.createdAt),
      isRead: note.isRead,
      href: note.linkUrl ?? undefined,
    }));
  }, [propNotifications, workspaceNotifications]);

  const effectiveWorkspaceName =
    mode === "tenant" &&
    (!workspaceName ||
      workspaceName === "Studio" ||
      workspaceName === "Codec Studio")
      ? (sessionCtx?.currentWorkspace?.workspace.name ?? workspaceName)
      : workspaceName;
  const effectiveWorkspaceStatus =
    workspaceStatus ?? sessionCtx?.currentWorkspace?.workspace.status;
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
          ...(effectiveIsPlatformAdmin || role === "platform_admin"
            ? [
                {
                  id: "admin",
                  label: "Admin",
                  shortLabel: "Admin",
                  href: "/admin",
                  icon: Building2Icon,
                  active: pathname.startsWith("/admin"),
                } satisfies StudioNavItem,
              ]
            : []),
          ...(canManageBilling(role, effectiveIsPlatformAdmin)
            ? [
                {
                  id: "billing",
                  label: "Billing & Storage",
                  shortLabel: "Billing",
                  href: "/billing",
                  icon: CreditCardIcon,
                  active: pathname.startsWith("/billing"),
                  section: "utility" as const,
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
          {
            id: "review",
            label: "Review Queue",
            shortLabel: "Review",
            href: "/review",
            icon: ClapperboardIcon,
            active: pathname.startsWith("/review"),
          },
          {
            id: "library",
            label: "Resource Library",
            shortLabel: "Library",
            href: "/library",
            icon: LayersIcon,
            active: pathname.startsWith("/library"),
          },
          {
            id: "guides",
            label: "Guides & SOPs",
            shortLabel: "Guides",
            href: "/guides",
            icon: BookOpenIcon,
            active: pathname.startsWith("/guides"),
          },
          ...(canAccessScriptsArea(role, effectiveIsPlatformAdmin)
            ? [
                {
                  id: "scripts",
                  label: "Scripts",
                  shortLabel: "Scripts",
                  href: "/scripts",
                  icon: FileTextIcon,
                  active: pathname.startsWith("/scripts"),
                } satisfies StudioNavItem,
              ]
            : []),
          ...(canAccessWorkspaceChat(role)
            ? [
                {
                  id: "chat",
                  label: "Chat",
                  shortLabel: "Chat",
                  href: "/chat",
                  icon: MessageSquareIcon,
                  active: pathname.startsWith("/chat"),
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
          ...(canManageBilling(role, effectiveIsPlatformAdmin)
            ? [
                {
                  id: "billing",
                  label: "Billing & Storage",
                  shortLabel: "Billing",
                  href: "/billing",
                  icon: CreditCardIcon,
                  active: pathname.startsWith("/billing"),
                  section: "utility" as const,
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
          ...(effectiveIsPlatformAdmin || role === "platform_admin"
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
    active: m.workspaceName === effectiveWorkspaceName,
    onSelect: async () => {
      const targetOrigin = buildWorkspaceOrigin(
        m.workspaceSlug,
        window.location.origin,
      );
      const destPath = m.role === "client_reviewer" ? "/portal" : "/";
      try {
        const { token } = await api.createAuthHandoff(m.workspaceSlug, destPath);
        window.location.href = `${targetOrigin}/api/v1/auth/handoff/consume?token=${encodeURIComponent(token)}`;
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

  return (
    <StudioShell
      workspaceName={effectiveWorkspaceName}
      workspaceStatus={effectiveWorkspaceStatus}
      pageTitle={pageTitle}
      navItems={navItems}
      breadcrumbs={breadcrumbs}
      user={effectiveUser}
      workspaceOptions={workspaceOptions}
      onSwitchControlPlane={
        mode === "tenant"
          ? () => {
              window.location.href = `${buildControlPlaneOrigin(window.location.origin)}/`;
            }
          : undefined
      }
      notifications={notificationItems}
      onNotificationSelect={(note) => {
        void markNotificationRead(note.id);
        if (note.href) router.push(note.href);
      }}
      onMarkAllNotificationsRead={() => {
        void markAllNotificationsRead();
      }}
      onNavigateNotificationSettings={
        effectiveUser ? () => router.push("/settings/notifications") : undefined
      }
      headerActions={
        <>
          {mode === "tenant" && effectiveUser && canAccessWorkspaceChat(role) ? (
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              aria-label="Quick chat drawer"
              onClick={() => setQuickChatOpen(true)}
            >
              <MessageSquareIcon className="size-3.5" />
            </Button>
          ) : null}
          {mode === "tenant" && effectiveUser ? (
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              aria-label="Search workspace"
              onClick={() => setSearchOpen(true)}
            >
              <SearchIcon className="size-3.5" />
            </Button>
          ) : null}
          {headerActions}
        </>
      }
      inspector={inspector}
      banner={banner}
      onSignOut={effectiveUser ? () => void handleSignOut() : undefined}
      onNavigateSecurity={
        effectiveUser ? () => router.push("/settings/security") : undefined
      }
      renderLink={({ href, className, children: linkChildren, ...rest }) => (
        <Link href={href} className={className} {...rest}>
          {linkChildren}
        </Link>
      )}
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
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search projects, tasks, videos, messages..."
            />
            <Button type="submit" variant="brand">
              Search
            </Button>
          </form>
          {searchResults ? (
            <div className="max-h-72 space-y-3 overflow-y-auto text-xs">
              {searchResults.projects.length > 0 ? (
                <div className="space-y-1">
                  <p className="font-medium text-muted-foreground">Projects</p>
                  {searchResults.projects.map((p) => (
                    <Link
                      key={p.id}
                      href={`/projects/${encodeURIComponent(p.id)}`}
                      onClick={() => setSearchOpen(false)}
                      className="block rounded-lg bg-[#1B1B1F] px-3 py-2 text-foreground hover:bg-muted"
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
                      href={`/projects/${encodeURIComponent(t.projectId)}`}
                      onClick={() => setSearchOpen(false)}
                      className="block rounded-lg bg-[#1B1B1F] px-3 py-2 text-foreground hover:bg-muted"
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
                      className="block truncate rounded-lg bg-[#1B1B1F] px-3 py-2 text-foreground hover:bg-muted"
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

      <QuickChatDrawer
        open={quickChatOpen}
        onClose={() => setQuickChatOpen(false)}
      />
    </StudioShell>
  );
}
