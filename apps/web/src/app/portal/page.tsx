"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertCircleIcon,
  FilmIcon,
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
  PriorityHeroCard,
  Skeleton,
} from "@repo/ui";
import { ClientPortalShell } from "@/components/shell/client-portal-shell";
import {
  api,
  type ClientDeliverableRow,
  type MeResponse,
  type WorkspacePortalResponse,
} from "@/lib/api-client";
import { hasActiveSession } from "@/lib/auth-client";
import { errorCopy, CopyError } from "@/lib/reason-copy";
import { fetchAll, PICKER_CAP } from "@/lib/use-cursor-list";

/**
 * Every page of the portal: what is waiting and the per-project progress are
 * worked out from all the videos, so none may be left on a later page.
 */
async function readPortal() {
  const { items, truncated, first } = await fetchAll(
    (page) => api.getPortalContext(undefined, page),
    (page) =>
      page.deliverables.map((deliverable) => ({
        id: deliverable.id,
        deliverable,
        version: page.versions.find((v) => v.id === deliverable.currentVersion?.id),
      })),
  );
  const portalData: WorkspacePortalResponse = {
    ...first,
    deliverables: items.map((item) => item.deliverable),
    versions: items.flatMap((item) => item.version ?? []),
  };
  return { portalData, truncated };
}

export default function ClientPortalPage() {
  const [portal, setPortal] = React.useState<WorkspacePortalResponse | null>(
    null,
  );
  const [me, setMe] = React.useState<MeResponse | null>(null);
  const [cut, setCut] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    hasActiveSession()
      .then((signedIn) => {
        if (!signedIn) {
          throw new CopyError("Sign in on your workspace subdomain to open the Client Portal.");
        }
        return Promise.all([readPortal(), api.getMe()]);
      })
      .then(([{ portalData, truncated }, meData]) => {
        if (!active) return;
        setPortal(portalData);
        setCut(truncated);
        setMe(meData);
      })
      .catch((err) => {
        if (!active) return;
        setError(errorCopy(err, "Sign in on your workspace subdomain to open the Client Portal."));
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
        <Card className="mx-auto mt-8 w-full max-w-lg">
          <CardHeader>
            <CardTitle>Client portal access required</CardTitle>
            <CardDescription>
              {error ??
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

      {cut ? (
        <p className="text-xs text-muted-foreground">
          Only the {PICKER_CAP} most recently updated videos are shown, and progress counts only those.
        </p>
      ) : null}

      <div className="space-y-6">
        {(() => {
          // Every shared video stays watchable; only the client stage asks for a decision.
          const shared = portal.deliverables.filter((d) => d.currentVersion);
          const open = shared.filter((d) => d.status !== "approved" && d.status !== "delivered");
          const featured = open.find((d) => d.status === "awaiting_review") ?? open[0] ?? null;
          const awaiting = featured?.status === "awaiting_review";
          const otherVideos = shared.filter((d) => d !== featured);
          const featuredProject = featured
            ? portal.projects.find((p) => p.id === featured.projectId)
            : null;
          const posterOf = (deliverable: ClientDeliverableRow) =>
            portal.versions.find((v) => v.id === deliverable.currentVersion?.id)?.posterUrl ?? null;
          const watchHref = (deliverable: ClientDeliverableRow) =>
            `/portal/videos/${encodeURIComponent(deliverable.currentVersion!.id)}`;

          const approvedDeliverables = portal.deliverables.filter(
            (d) => d.status === "approved" || d.status === "delivered",
          );

          return (
            <>
              <PriorityHeroCard
                label={
                  awaiting
                    ? "Waiting for your approval"
                    : featured
                      ? "Latest video"
                      : "All caught up"
                }
                urgent={awaiting}
                headline={featured ? featured.name : "No videos waiting for approval"}
                subtitle={
                  featured
                    ? `${featuredProject?.name ?? "Project"}${
                        featuredProject?.dueAt
                          ? ` · Due ${new Date(
                              featuredProject.dueAt,
                            ).toLocaleDateString("en-US", {
                              month: "short",
                              day: "numeric",
                            })}`
                          : ""
                      }`
                    : "Published cuts ready for your sign-off will appear here."
                }
                mediaSlot={
                  featured ? (
                    <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-black/40 sm:w-72">
                      {posterOf(featured) ? (
                        <img
                          src={posterOf(featured)!}
                          alt={featured.name}
                          className="h-full w-full object-cover"
                        />
                      ) : null}
                      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                        <span className="flex size-10 items-center justify-center rounded-full bg-black/50 text-white">
                          <FilmIcon className="size-5" />
                        </span>
                      </div>
                    </div>
                  ) : undefined
                }
                ctaSlot={
                  featured ? (
                    <Link
                      href={watchHref(featured)}
                      className="inline-flex min-h-11 items-center gap-2 rounded-full bg-accent-bg px-5 py-2.5 text-xs font-semibold text-accent-fg transition-opacity hover:opacity-90"
                    >
                      <PlayIcon className="size-4" />
                      Watch &amp; Review
                    </Link>
                  ) : null
                }
              />

              {otherVideos.length > 0 ? (
                <section className="space-y-2">
                  <h2 className="text-sm font-medium text-foreground">
                    Other videos
                  </h2>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {otherVideos.map((video) => {
                      const proj = portal.projects.find(
                        (p) => p.id === video.projectId,
                      );
                      const poster = posterOf(video);
                      return (
                        <Link
                          key={video.id}
                          href={watchHref(video)}
                          className="group overflow-hidden rounded-2xl border border-border bg-surface p-4 transition-colors hover:border-foreground/20"
                        >
                          <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-black/40">
                            {poster ? (
                              <img
                                src={poster}
                                alt={video.name}
                                className="h-full w-full object-cover"
                              />
                            ) : null}
                            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                              <span className="flex size-9 items-center justify-center rounded-full bg-black/50 text-white">
                                <PlayIcon className="size-4" />
                              </span>
                            </div>
                          </div>
                          <div className="mt-3 space-y-1">
                            <p className="truncate text-sm font-medium text-foreground">
                              {video.name}
                            </p>
                            <p className="truncate text-xs text-muted-foreground">
                              {proj?.name ?? "Project"}
                            </p>
                          </div>
                        </Link>
                      );
                    })}
                  </div>
                </section>
              ) : null}

              <section className="rounded-2xl border border-border bg-surface p-6">
                <h2 className="mb-2 text-sm font-medium text-foreground">
                  Project progress
                </h2>
                {portal.projects.length === 0 ? (
                  <div className="rounded-xl bg-raised px-4 py-6 text-center">
                    <p className="text-xs font-medium text-foreground">
                      No active projects
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Assigned projects and milestones will appear here.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-4 pt-2">
                    {portal.projects.map((proj) => {
                      const projItems = portal.deliverables.filter(
                        (d) => d.projectId === proj.id,
                      );
                      const doneCount = projItems.filter(
                        (d) => d.status === "approved" || d.status === "delivered",
                      ).length;
                      const totalCount = projItems.length;
                      const pct =
                        totalCount > 0
                          ? Math.round((doneCount / totalCount) * 100)
                          : 0;

                      return (
                        <div key={proj.id} className="space-y-2">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="truncate font-medium text-foreground">
                              {proj.name}
                            </span>
                            <span className="shrink-0 font-mono text-xs text-muted-foreground">
                              {totalCount > 0
                                ? `${doneCount}/${totalCount} approved`
                                : "In progress"}
                            </span>
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded-full bg-raised">
                            <div
                              className="h-full rounded-full bg-status-success transition-all"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              <DashboardListCard
                title="Approved and delivered"
                count={approvedDeliverables.length}
                emptyTitle="No approved deliverables yet"
                emptyDescription="Deliverables you approve will be listed here."
                items={approvedDeliverables.map((item) => {
                  const proj = portal.projects.find(
                    (p) => p.id === item.projectId,
                  );
                  return {
                    id: item.id,
                    title: item.name,
                    subtitle: `${proj?.name ?? "Project"}${
                      item.deliveredAt
                        ? ` · ${new Date(item.deliveredAt).toLocaleDateString(
                            "en-US",
                            { month: "short", day: "numeric" },
                          )}`
                        : ""
                    }`,
                    badgeLabel: item.status === "delivered" ? "Delivered" : "Approved",
                    badgeTone: "green" as const,
                  };
                })}
              />
            </>
          );
        })()}
      </div>
    </ClientPortalShell>
  );
}
