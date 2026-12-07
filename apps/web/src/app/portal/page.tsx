"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  ClapperboardIcon,
  FolderKanbanIcon,
  LockIcon,
  MessageSquareIcon,
  PlayIcon,
} from "lucide-react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Separator,
  Skeleton,
} from "@repo/ui";
import { ClientPortalShell } from "@/components/portal/client-portal-shell";
import {
  api,
  ApiClientError,
  type MeResponse,
  type WorkspacePortalResponse,
} from "@/lib/api-client";
import { hasActiveSession } from "@/lib/auth-client";

export default function ClientPortalPage() {
  const [portal, setPortal] = React.useState<WorkspacePortalResponse | null>(
    null,
  );
  const [me, setMe] = React.useState<MeResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{
    code: string;
    message: string;
  } | null>(null);

  React.useEffect(() => {
    let active = true;
    hasActiveSession()
      .then((signedIn) => {
        if (!signedIn) {
          throw new ApiClientError(
            401,
            "UNAUTHORIZED",
            "Sign in on your workspace subdomain to open the Client Portal.",
          );
        }
        return Promise.all([api.getPortalContext(), api.getMe()]);
      })
      .then(([portalData, meData]) => {
        if (!active) return;
        setPortal(portalData);
        setMe(meData);
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof ApiClientError) {
          setError({ code: err.code, message: err.message });
        } else {
          setError({
            code: "LOAD_FAILED",
            message:
              "Sign in on your workspace subdomain to open the Client Portal.",
          });
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  if (loading) {
    return (
      <ClientPortalShell workspaceName="Client Review Portal">
        <div className="grid gap-5 lg:grid-cols-12">
          <Skeleton className="aspect-video w-full rounded-xl lg:col-span-8" />
          <Skeleton className="h-80 w-full rounded-xl lg:col-span-4" />
        </div>
      </ClientPortalShell>
    );
  }

  if (error || !portal) {
    return (
      <ClientPortalShell workspaceName="Client Review Portal">
        <Card className="mx-auto mt-8 w-full max-w-lg border-t-2 border-t-studio-red">
          <CardHeader>
            <CardTitle>Client portal access required</CardTitle>
            <CardDescription>
              {error?.message ??
                "Please sign in with an invited client reviewer account."}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-3">
            <Button variant="brand" asChild>
              <Link href="/sign-in?redirect=/portal">Sign in to portal</Link>
            </Button>
            <Button variant="outline" asChild>
              <Link href="/accept-invite">Accept invitation</Link>
            </Button>
          </CardContent>
        </Card>
      </ClientPortalShell>
    );
  }

  return (
    <ClientPortalShell
      workspaceName={portal.workspace?.name ?? "Client Portal"}
      workspaceStatus={portal.workspace?.status}
      clientName={portal.client?.company ?? portal.client?.name ?? null}
      user={me ? { name: me.user.name, email: me.user.email } : null}
    >
      {portal.workspace?.status === "read_only" ? (
        <Alert variant="warning">
          <AlertCircleIcon />
          <AlertTitle>Workspace in read-only mode</AlertTitle>
          <AlertDescription>
            You can continue watching delivered previews and reviewing project status updates.
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Frame.io-inspired Distraction-Free Cinema Theater */}
      <div className="grid gap-5 lg:grid-cols-12">
        {/* Left 8 cols: 16:9 Cinema Stage + Transport Scrubber */}
        <section className="flex flex-col gap-3 lg:col-span-8">
          <div className="overflow-hidden rounded-xl border border-border bg-card">
            {/* Stage Header */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
              <div className="flex items-center gap-2 min-w-0">
                <ClapperboardIcon className="size-4 shrink-0 text-studio-red" />
                <span className="truncate text-sm font-medium">
                  {portal.client
                    ? `${portal.client.name} — Review Stage`
                    : "Client Screening Stage"}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Badge variant="outline" className="font-mono text-xs">
                  HLS READY
                </Badge>
                <Badge variant="secondary" className="font-mono text-xs">
                  v1
                </Badge>
              </div>
            </div>

            {/* Screening Stage / Client-Visible Videos */}
            <div className="p-6">
              {portal.videos.length > 0 ? (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h1 className="text-lg font-semibold tracking-tight">
                      Videos Ready for Review
                    </h1>
                    <Badge variant="secondary" className="studio-tabular">
                      {portal.videos.length} deliverable
                      {portal.videos.length === 1 ? "" : "s"}
                    </Badge>
                  </div>
                  <div className="divide-y divide-border rounded-lg border border-border bg-background">
                    {portal.videos.map((vid) => {
                      const proj = portal.projects.find(
                        (p) => p.id === vid.projectId,
                      );
                      return (
                        <div
                          key={vid.versionId}
                          className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-foreground">
                              {vid.title}
                            </p>
                            <p className="truncate text-xs text-muted-foreground">
                              {proj?.name ?? "Project"}
                              {vid.folderName ? ` · ${vid.folderName}` : ""} · v
                              {vid.versionNumber}
                            </p>
                          </div>
                          <Button asChild size="sm">
                            <Link
                              href={`/portal/videos/${encodeURIComponent(vid.versionId)}`}
                            >
                              <PlayIcon className="size-3.5" />
                              Watch &amp; Review
                            </Link>
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center py-12 text-center">
                  <div className="flex size-12 items-center justify-center rounded-full border border-border bg-card text-foreground">
                    <PlayIcon className="size-5" />
                  </div>
                  <h1 className="mt-3 text-lg font-semibold tracking-tight">
                    No client-visible videos yet
                  </h1>
                  <p className="mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">
                    When your agency publishes a cut for review, it will appear here with frame-accurate comments, annotations, and approval controls.
                  </p>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between border-t border-border bg-card px-4 py-2.5 text-xs text-muted-foreground">
              <span>
                {portal.client?.company ?? portal.client?.name ?? "Client scope"}
              </span>
              <div className="flex items-center gap-2">
                <LockIcon className="size-3.5 text-studio-success" />
                <span>Internal rough cuts &amp; notes hidden</span>
              </div>
            </div>
          </div>
        </section>

        {/* Right 4 cols: Scoped Deliverables & Approval Panel */}
        <aside className="flex flex-col gap-4 lg:col-span-4">
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <FolderKanbanIcon className="size-4 text-studio-red" />
                  Scoped Deliverables
                </CardTitle>
                <Badge variant="secondary" className="studio-tabular">
                  {portal.projects.length > 0
                    ? `${portal.projects.length} projects`
                    : "Client scope"}
                </Badge>
              </div>
              <CardDescription>
                {portal.client?.company
                  ? `Approved visibility scope for ${portal.client.company}.`
                  : "Authorized projects and review statuses for your organization."}
              </CardDescription>
            </CardHeader>

            <CardContent className="flex flex-col gap-3">
              {portal.deliverables.length > 0 ? (
                portal.deliverables.map((item) => {
                  const proj = portal.projects.find((p) => p.id === item.projectId);
                  return (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-3 rounded-lg border border-border bg-background px-3.5 py-2.5"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-xs font-medium text-foreground">
                          {item.title}
                        </p>
                        <p className="truncate text-[11px] text-muted-foreground">
                          {proj?.name ?? "Project"}
                          {item.dueAt
                            ? ` · Due ${new Date(item.dueAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`
                            : ""}
                        </p>
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                        <span
                          className="size-2 rounded-full"
                          style={{ backgroundColor: item.statusColor }}
                        />
                        {item.statusLabel}
                      </span>
                    </div>
                  );
                })
              ) : portal.projects.length > 0 ? (
                portal.projects.map((proj) => (
                  <div
                    key={proj.id}
                    className="flex items-center justify-between gap-3 rounded-lg border border-border bg-background px-3.5 py-2.5"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-foreground">
                        {proj.name}
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        Awaiting deliverables
                      </p>
                    </div>
                    <Badge variant="info">{proj.status}</Badge>
                  </div>
                ))
              ) : (
                <Empty className="p-5">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <FolderKanbanIcon />
                    </EmptyMedia>
                    <EmptyTitle>No deliverables in review</EmptyTitle>
                    <EmptyDescription>
                      Once your agency team publishes cuts for review, they appear here for timestamped feedback and sign-off.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              )}

              <Separator />

              <div className="flex flex-col gap-2">
                <p className="text-xs font-medium text-foreground">
                  Client Review Actions
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <Button variant="outline" size="sm" disabled>
                    <MessageSquareIcon data-icon="inline-start" />
                    Request changes
                  </Button>
                  <Button variant="default" size="sm" disabled>
                    <CheckCircle2Icon data-icon="inline-start" />
                    Approve cut
                  </Button>
                </div>
              </div>
            </CardContent>

            <CardFooter className="border-t border-border pt-4 text-xs text-muted-foreground">
              <div className="flex items-center gap-2">
                <CheckCircle2Icon className="size-3.5 shrink-0 text-studio-success" />
                <span>
                  Internal workloads, payout rates, and internal team notes are excluded from client views.
                </span>
              </div>
            </CardFooter>
          </Card>
        </aside>
      </div>
    </ClientPortalShell>
  );
}
