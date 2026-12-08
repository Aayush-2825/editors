"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertCircleIcon,
  LockIcon,
  PlayIcon,
} from "lucide-react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DashboardListCard,
  KpiTileCard,
  PriorityHeroCard,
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

      <div className="space-y-5">
        <PriorityHeroCard
          label="Videos Waiting for Approval"
          metric={portal.videos.length}
          urgent={portal.videos.length > 0}
          deltaLabel={
            portal.videos.length > 0
              ? `${portal.videos.length} deliverable(s) ready`
              : "All caught up"
          }
          subtitle={
            portal.videos.length > 0
              ? "Review cuts, leave frame-accurate annotations, and approve or request changes."
              : "Your agency has not published new cuts for review yet."
          }
          ctaSlot={
            portal.videos[0] ? (
              <Link
                href={`/portal/videos/${encodeURIComponent(portal.videos[0].versionId)}`}
                className="inline-flex min-h-11 items-center gap-2 rounded-full bg-[#FACC15] px-5 py-2.5 text-xs font-semibold text-[#0A0A0A] transition-opacity hover:opacity-90"
              >
                <PlayIcon className="size-4" />
                Watch &amp; Review
              </Link>
            ) : null
          }
        />

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <KpiTileCard
            label="Videos Ready"
            value={portal.videos.length}
            accent={portal.videos.length > 0 ? "amber" : "green"}
          />
          <KpiTileCard
            label="Active Projects"
            value={portal.projects.length}
            accent="neutral"
          />
          <KpiTileCard
            label="Deliverables"
            value={portal.deliverables.length}
            accent="green"
          />
        </div>

        <div className="grid gap-5 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <DashboardListCard
              title="Videos Ready for Review"
              count={portal.videos.length}
              emptyTitle="No client-visible videos yet"
              emptyDescription="Published cuts will appear here for timestamped feedback and approval."
              headerAction={
                <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <LockIcon className="size-3.5 text-studio-success" />
                  Client scope
                </span>
              }
              items={portal.videos.map((vid) => {
                const proj = portal.projects.find((p) => p.id === vid.projectId);
                return {
                  id: vid.versionId,
                  title: vid.title,
                  subtitle: `${proj?.name ?? "Project"}${vid.folderName ? ` · ${vid.folderName}` : ""}`,
                  badgeLabel: `v${vid.versionNumber}`,
                  badgeTone: "amber" as const,
                  actionSlot: (
                    <Button asChild size="sm" className="rounded-full">
                      <Link
                        href={`/portal/videos/${encodeURIComponent(vid.versionId)}`}
                      >
                        <PlayIcon className="size-3.5" />
                        Watch &amp; Review
                      </Link>
                    </Button>
                  ),
                };
              })}
            />
          </div>

          <div className="lg:col-span-5">
            <DashboardListCard
              title="Deliverable Statuses"
              count={portal.deliverables.length}
              emptyTitle="No deliverables scheduled"
              emptyDescription="Project milestones and deliverable statuses will appear here."
              items={portal.deliverables.map((item) => {
                const proj = portal.projects.find((p) => p.id === item.projectId);
                return {
                  id: item.id,
                  title: item.title,
                  subtitle: `${proj?.name ?? "Project"}${
                    item.dueAt
                      ? ` · Due ${new Date(item.dueAt).toLocaleDateString("en-US", {
                          month: "short",
                          day: "numeric",
                        })}`
                      : ""
                  }`,
                  badgeLabel: item.statusLabel,
                  badgeTone:
                    item.systemCategory === "approved" ||
                    item.systemCategory === "delivered"
                      ? ("green" as const)
                      : item.systemCategory === "changes_requested"
                        ? ("urgent" as const)
                        : ("neutral" as const),
                };
              })}
            />
          </div>
        </div>
      </div>
    </ClientPortalShell>
  );
}
