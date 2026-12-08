"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ActivityIcon,
  AlertCircleIcon,
  ArrowRightIcon,
  Building2Icon,
  ExternalLinkIcon,
  FolderKanbanIcon,
  UserPlusIcon,
  UsersIcon,
} from "lucide-react";
import { hasClientRoleHint } from "@repo/auth-client";
import type { AuditLogEntry } from "@repo/shared";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  BrandMark,
  Button,
  CountNumeral,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  FilmLeader,
  RoleGlyph,
  Skeleton,
  StatusGlyph,
  formatAuditActionLabel,
  formatRoleLabel,
  getClipColor,
} from "@repo/ui";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { StudioPuckDashboard } from "@/components/dashboard/studio-puck-dashboard";
import {
  api,
  type MeResponse,
  type PlatformWorkspaceRow,
  type WorkspaceCurrentResponse,
  type WorkspaceProjectRow,
} from "@/lib/api-client";
import { hasActiveSession } from "@/lib/auth-client";
import { buildWorkspaceOrigin } from "@/lib/tenant";

function getTimeGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.max(0, Math.floor(diffMs / 60000));
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

export function WorkspaceHomeClient({
  mode,
  tenantSlug,
}: {
  mode: "control-plane" | "tenant";
  tenantSlug: string | null;
}) {
  const router = useRouter();
  const [loading, setLoading] = React.useState(true);
  const [me, setMe] = React.useState<MeResponse | null>(null);
  const [platformWorkspaces, setPlatformWorkspaces] = React.useState<
    PlatformWorkspaceRow[]
  >([]);
  const [tenantCurrent, setTenantCurrent] =
    React.useState<WorkspaceCurrentResponse | null>(null);
  const [assignedProjects, setAssignedProjects] = React.useState<
    WorkspaceProjectRow[]
  >([]);
  const [auditLogs, setAuditLogs] = React.useState<AuditLogEntry[]>([]);

  React.useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      try {
        const signedIn = await hasActiveSession();
        if (!active) return;
        if (!signedIn) {
          router.replace("/sign-in");
          return;
        }

        if (mode === "tenant" && tenantSlug) {
          const [current, meData] = await Promise.all([
            api.getCurrentWorkspace(tenantSlug),
            api.getMe().catch(() => null),
          ]);
          if (!active) return;

          if (current.actor.role === "client_reviewer") {
            router.replace("/portal");
            return;
          }

          setTenantCurrent(current);
          if (meData) setMe(meData);

          if (
            hasClientRoleHint(current.actor.role, [
              "platform_admin",
              "agency_owner",
              "project_manager",
            ])
          ) {
            const auditRes = await api
              .listAuditLogs(5, 0, tenantSlug)
              .catch(() => null);
            if (active && auditRes) {
              setAuditLogs(auditRes.auditLogs);
            }
          } else {
            const projRes = await api
              .listProjects(tenantSlug)
              .catch(() => null);
            if (active && projRes) {
              setAssignedProjects(
                projRes.projects.filter((p) => p.isAssignedToMe),
              );
            }
          }
        } else {
          const meData = await api.getMe();
          if (!active) return;
          setMe(meData);
          if (meData.user.isPlatformAdmin) {
            const wsRes = await api.listPlatformWorkspaces().catch(() => null);
            if (active && wsRes) {
              setPlatformWorkspaces(wsRes.workspaces);
            }
          }
        }
      } catch {
        if (active) {
          router.replace("/sign-in");
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    void load();
    return () => {
      active = false;
    };
  }, [mode, tenantSlug, router]);

  const frameMemberships =
    me?.memberships.map((m) => ({
      id: m.id,
      workspaceName: m.workspaceName,
      workspaceSlug: m.workspaceSlug,
      role: m.role,
    })) ?? [];

  const todayLabel = new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(new Date());

  // Tenant Studio Home
  if (mode === "tenant" && tenantSlug) {
    if (loading) {
      return (
        <AppStudioFrame
          mode="tenant"
          workspaceName="Studio"
          breadcrumbs={[]}
          pageTitle="Home"
        >
          <div className="flex flex-col gap-6">
            <div className="flex flex-col gap-2">
              <Skeleton className="h-10 w-64" />
              <Skeleton className="h-4 w-40" />
            </div>
            <div className="grid gap-6 lg:grid-cols-12">
              <Skeleton className="h-[232px] rounded-lg lg:col-span-5" />
              <Skeleton className="h-[232px] rounded-lg lg:col-span-3" />
              <Skeleton className="h-[232px] rounded-lg lg:col-span-4" />
            </div>
            <Skeleton className="h-48 w-full rounded-lg" />
          </div>
        </AppStudioFrame>
      );
    }

    if (!tenantCurrent) {
      return (
        <AppStudioFrame
          mode="tenant"
          workspaceName="Studio"
          breadcrumbs={[]}
          pageTitle="Sign in"
        >
          <div className="mx-auto mt-10 max-w-md">
            <Empty className="rounded-lg border border-border bg-card">
              <EmptyHeader>
                <FilmLeader size={160} />
                <EmptyTitle>Sign in to continue</EmptyTitle>
                <EmptyDescription>
                  Sign in with an invited studio account.
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent className="flex-row flex-wrap justify-center">
                <Button variant="brand" asChild>
                  <Link href="/sign-in">
                    Sign in
                    <ArrowRightIcon data-icon="inline-end" />
                  </Link>
                </Button>
                <Button variant="outline" asChild>
                  <Link href="/accept-invite">Accept invitation</Link>
                </Button>
              </EmptyContent>
            </Empty>
          </div>
        </AppStudioFrame>
      );
    }

    const { workspace, actor } = tenantCurrent;
    const canManageTeam = hasClientRoleHint(actor.role, [
      "platform_admin",
      "agency_owner",
      "project_manager",
    ]);
    const firstName = actor.name.split(" ")[0] ?? actor.name;

    const notifications = auditLogs.slice(0, 4).map((entry) => ({
      id: entry.id,
      title: formatAuditActionLabel(entry.action),
      detail: formatRelativeTime(entry.createdAt),
    }));

    return (
      <AppStudioFrame
        mode="tenant"
        workspaceName={workspace.name}
        workspaceStatus={workspace.status}
        breadcrumbs={[]}
        pageTitle="Home"
        memberships={frameMemberships}
        notifications={notifications}
        isPlatformAdmin={actor.isPlatformAdmin}
        user={{
          name: actor.name,
          email: actor.email,
          role: actor.role ?? undefined,
        }}
        banner={
          workspace.status === "read_only" ? (
            <Alert variant="warning">
              <AlertCircleIcon />
              <AlertTitle>Workspace is in read-only grace period</AlertTitle>
              <AlertDescription>
                Existing cuts, scripts, and client review links remain playable while mutations are paused.
              </AlertDescription>
            </Alert>
          ) : null
        }
      >
        <div className="flex flex-col gap-6">
          {/* Header: 40px Geist Greeting + Caption Date + Actions */}
          <header className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
            <div className="flex flex-col gap-1.5">
              <h1 className="text-[32px] leading-[1.05] font-medium tracking-[-0.03em] text-foreground md:text-[40px]">
                {getTimeGreeting()}, {firstName}
              </h1>
              <p className="text-caption text-muted-foreground">
                {workspace.name} · {todayLabel}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {canManageTeam ? (
                <Button variant="brand" asChild>
                  <Link href="/team">
                    <UsersIcon data-icon="inline-start" />
                    Manage team &amp; invites
                  </Link>
                </Button>
              ) : null}
            </div>
          </header>

          {actor.role !== "client_reviewer" ? (
            <StudioPuckDashboard
              role={actor.role}
              actorUserId={actor.userId}
              assignedProjects={assignedProjects}
            />
          ) : null}

          {!canManageTeam && actor.role !== "editor" && assignedProjects.length > 0 ? (
            <section
              aria-label="Assigned projects"
              className="flex flex-col gap-3"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-label text-muted-foreground">
                  Assigned projects &amp; folders
                </h2>
                <Link
                  href="/projects"
                  className="text-xs text-muted-foreground hover:text-foreground"
                >
                  View all projects
                </Link>
              </div>
              <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
                {assignedProjects.slice(0, 5).map((proj) => (
                  <Link
                    key={proj.id}
                    href={`/projects/${encodeURIComponent(proj.id)}`}
                    className="flex items-center justify-between gap-3 px-4 py-3 text-xs hover:bg-muted/40"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <FolderKanbanIcon className="size-4 shrink-0 text-muted-foreground" />
                      <span className="truncate font-medium text-foreground">
                        {proj.name}
                      </span>
                      {proj.assignedFolders && proj.assignedFolders.length > 0 ? (
                        <span className="truncate text-muted-foreground">
                          · Folders: {proj.assignedFolders.join(", ")}
                        </span>
                      ) : null}
                    </div>
                    <span className="font-mono text-muted-foreground">
                      {proj.openTasks} open
                    </span>
                  </Link>
                ))}
              </div>
            </section>
          ) : null}

          {/* Recent Activity: managers only, max 5 rows */}
          {canManageTeam ? (
            <section aria-label="Recent activity" className="flex flex-col gap-3">
              <h2 className="text-label text-muted-foreground">Recent activity</h2>

            {auditLogs.length === 0 ? (
              <div className="flex h-12 items-center rounded-lg border border-border bg-card px-4 text-caption text-tertiary-foreground">
                No recent activity
              </div>
            ) : (
              <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
                {auditLogs.slice(0, 5).map((entry) => {
                  const clip = getClipColor(entry.action);
                  const isInvite = entry.action.includes("invit");
                  return (
                    <div
                      key={entry.id}
                      className="flex h-12 items-center justify-between gap-3 px-4"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <span
                          aria-hidden="true"
                          style={{
                            backgroundColor: clip.softBg,
                            color: clip.textHex,
                          }}
                          className="flex size-7 shrink-0 items-center justify-center rounded-md"
                        >
                          {isInvite ? (
                            <UserPlusIcon className="size-4 stroke-[1.5]" />
                          ) : (
                            <ActivityIcon className="size-4 stroke-[1.5]" />
                          )}
                        </span>
                        <span className="truncate text-body text-foreground">
                          {formatAuditActionLabel(entry.action)}
                        </span>
                      </div>
                      <span className="studio-tabular shrink-0 text-caption text-tertiary-foreground">
                        {formatRelativeTime(entry.createdAt)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
          ) : null}
        </div>
      </AppStudioFrame>
    );
  }

  // Root Loading
  if (loading) {
    return (
      <AppStudioFrame
        mode="control-plane"
        workspaceName="Codec Studio"
        breadcrumbs={[]}
        pageTitle="Studios"
      >
        <div className="flex flex-col gap-6">
          <Skeleton className="h-10 w-64" />
          <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            <Skeleton className="h-36 rounded-lg" />
            <Skeleton className="h-36 rounded-lg" />
            <Skeleton className="h-36 rounded-lg" />
          </div>
        </div>
      </AppStudioFrame>
    );
  }

  // Signed-out Root Landing
  if (!me) {
    return (
      <div className="flex min-h-dvh w-full max-w-full flex-col justify-between overflow-x-hidden bg-background text-foreground">
        <header className="flex h-12 items-center justify-between border-b border-border px-4 md:px-10">
          <div className="flex items-center gap-2.5 text-label text-foreground">
            <span className="flex size-7 items-center justify-center rounded-md bg-studio-red text-studio-red-foreground">
              <BrandMark className="size-4" />
            </span>
            <span>Codec Studio</span>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" asChild>
              <Link href="/accept-invite">Accept invite</Link>
            </Button>
            <Button variant="outline" size="sm" asChild>
              <Link href="/sign-in">Sign in</Link>
            </Button>
          </div>
        </header>

        <main className="mx-auto flex w-full max-w-[1200px] flex-1 flex-col justify-center gap-6 px-4 py-12 md:px-10">
          <h1 className="text-display max-w-xl text-foreground">
            Codec Studio
          </h1>
          <div className="flex flex-wrap gap-3">
            <Button variant="brand" asChild>
              <Link href="/sign-in">
                Sign in
                <ArrowRightIcon data-icon="inline-end" />
              </Link>
            </Button>
            <Button variant="outline" asChild>
              <Link href="/accept-invite">Accept invitation</Link>
            </Button>
          </div>
        </main>
      </div>
    );
  }

  // Signed-in Studio Launcher
  const firstName = me.user.name.split(" ")[0] ?? me.user.name;

  return (
    <AppStudioFrame
      mode="control-plane"
      workspaceName="Codec Studio"
      breadcrumbs={[]}
      pageTitle="Studios"
      memberships={frameMemberships}
      user={{
        name: me.user.name,
        email: me.user.email,
        role: me.user.isPlatformAdmin ? "platform_admin" : undefined,
      }}
    >
      <div className="flex flex-col gap-8">
        <header className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div className="flex flex-col gap-1.5">
            <h1 className="text-[32px] leading-[1.05] font-medium tracking-[-0.03em] text-foreground md:text-[40px]">
              {getTimeGreeting()}, {firstName}
            </h1>
            <p className="text-caption text-muted-foreground">{todayLabel}</p>
          </div>

          <div className="flex flex-wrap gap-2.5">
            {me.user.isPlatformAdmin &&
            (platformWorkspaces.length > 0 || me.memberships.length > 0) ? (
              <Button variant="brand" asChild>
                <Link href="/admin">
                  <Building2Icon data-icon="inline-start" />
                  Platform Admin
                </Link>
              </Button>
            ) : null}
          </div>
        </header>

        {me.user.isPlatformAdmin && platformWorkspaces.length > 0 ? (
          <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {platformWorkspaces.map((ws) => {
              const clip = getClipColor(ws.id);
              const targetOrigin =
                typeof window !== "undefined"
                  ? buildWorkspaceOrigin(ws.slug, window.location.origin)
                  : `https://${ws.slug}`;
              return (
                <a
                  key={ws.id}
                  href={`${targetOrigin}/`}
                  style={{
                    borderLeftWidth: "3px",
                    borderLeftColor: clip.hex,
                  }}
                  className="flex flex-col justify-between gap-5 rounded-lg border border-border bg-card p-6 transition-colors hover:bg-secondary/60"
                >
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="truncate text-heading text-foreground">
                      {ws.name}
                    </h2>
                    <StatusGlyph
                      kind={
                        ws.status === "active"
                          ? "active"
                          : ws.status === "read_only"
                            ? "read_only"
                            : "suspended"
                      }
                    />
                  </div>
                  <div className="flex items-center justify-between text-caption text-muted-foreground">
                    <span>
                      <CountNumeral value={ws.memberCount} className="text-foreground" />{" "}
                      {ws.memberCount === 1 ? "member" : "members"}
                    </span>
                    <ExternalLinkIcon className="size-4 stroke-[1.5]" />
                  </div>
                </a>
              );
            })}
          </div>
        ) : me.memberships.length === 0 ? (
          <Empty className="rounded-lg border border-border bg-card">
            <EmptyHeader>
              <FilmLeader size={160} />
              <EmptyTitle>No studios yet</EmptyTitle>
            </EmptyHeader>
            <EmptyContent>
              {me.user.isPlatformAdmin ? (
                <Button variant="brand" asChild>
                  <Link href="/admin">Open Platform Admin</Link>
                </Button>
              ) : (
                <Button variant="brand" asChild>
                  <Link href="/accept-invite">Accept invitation</Link>
                </Button>
              )}
            </EmptyContent>
          </Empty>
        ) : (
          <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {me.memberships.map((m) => {
              const clip = getClipColor(m.workspaceId);
              const path = m.role === "client_reviewer" ? "/portal" : "/";
              const targetOrigin =
                typeof window !== "undefined"
                  ? buildWorkspaceOrigin(m.workspaceSlug, window.location.origin)
                  : `https://${m.workspaceSlug}`;
              return (
                <a
                  key={m.id}
                  href={`${targetOrigin}${path}`}
                  style={{
                    borderLeftWidth: "3px",
                    borderLeftColor: clip.hex,
                  }}
                  className="flex flex-col justify-between gap-5 rounded-lg border border-border bg-card p-6 transition-colors hover:bg-secondary/60"
                >
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="truncate text-heading text-foreground">
                      {m.workspaceName}
                    </h2>
                    <StatusGlyph
                      kind={
                        m.workspaceStatus === "active"
                          ? "active"
                          : m.workspaceStatus === "read_only"
                            ? "read_only"
                            : "suspended"
                      }
                    />
                  </div>
                  <div className="flex items-center justify-between text-caption text-muted-foreground">
                    <span className="inline-flex items-center gap-2">
                      <RoleGlyph role={m.role} />
                      <span>{formatRoleLabel(m.role)}</span>
                    </span>
                    <ExternalLinkIcon className="size-4 stroke-[1.5]" />
                  </div>
                </a>
              );
            })}
          </div>
        )}
      </div>
    </AppStudioFrame>
  );
}
