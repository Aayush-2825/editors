"use client";

import * as React from "react";
import Link from "next/link";
import { Puck, Render, type Config, type Data } from "@puckeditor/core";
import "@puckeditor/core/puck.css";
import {
  DownloadIcon,
  FilmIcon,
  LayoutGridIcon,
  SlidersHorizontalIcon,
  WalletIcon,
} from "lucide-react";
import type { AuditLogEntry } from "@repo/shared";
import {
  BYTES_PER_GB,
  canViewPayouts,
  getDefaultDashboardLayoutForRole,
  type PuckDashboardLayout,
  type WorkspaceRole,
} from "@repo/shared";
import {
  Button,
  CountNumeral,
  DashboardListCard,
  HatchedBarChart,
  KpiTileCard,
  LevelMeter,
  PriorityHeroCard,
  RenderBar,
  formatAuditActionLabel,
  toast,
} from "@repo/ui";
import {
  api,
  ApiClientError,
  type PayoutSummaryResponse,
  type WorkloadResponse,
  type WorkspaceProjectRow,
  type WorkspaceTaskRow,
} from "@/lib/api-client";

type WidgetProps = { title?: string };
type DashboardPuckProps = {
  priority_hero: WidgetProps;
  kpi_summary: WidgetProps;
  inactivity_alerts: WidgetProps;
  workload_table: WidgetProps;
  upload_cadence: WidgetProps;
  clips_needing_revision: WidgetProps;
  editor_payouts: WidgetProps;
  storage_meter: WidgetProps;
};

interface StudioPuckDashboardProps {
  role: WorkspaceRole | null;
  actorUserId: string;
  assignedProjects?: WorkspaceProjectRow[];
  auditLogs?: AuditLogEntry[];
}

function formatCents(cents: number, currency = "USD"): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
  }).format(cents / 100);
}

export function StudioPuckDashboard({
  role,
  actorUserId,
  assignedProjects = [],
  auditLogs = [],
}: StudioPuckDashboardProps) {
  const [myProjectsOnly, setMyProjectsOnly] = React.useState(false);
  const [customizing, setCustomizing] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [savingLayout, setSavingLayout] = React.useState(false);
  const [workload, setWorkload] = React.useState<WorkloadResponse | null>(null);
  const [payouts, setPayouts] = React.useState<PayoutSummaryResponse | null>(
    null,
  );
  const [myTasks, setMyTasks] = React.useState<WorkspaceTaskRow[]>([]);
  const [layout, setLayout] = React.useState<PuckDashboardLayout>(() =>
    getDefaultDashboardLayoutForRole(role),
  );

  const showPayouts = canViewPayouts(role);
  const canViewStudioWorkload =
    role === "agency_owner" || role === "project_manager";

  React.useEffect(() => {
    let active = true;
    const scopedOnly = canViewStudioWorkload ? myProjectsOnly : true;
    Promise.all([
      api.getWorkload(scopedOnly),
      api.getDashboardLayout(),
      showPayouts ? api.getPayoutSummary() : Promise.resolve(null),
      role === "editor" || role === "scriptwriter"
        ? api.listTasks({ assigneeId: actorUserId, limit: 8 }).catch(() => null)
        : Promise.resolve(null),
    ])
      .then(([wl, lay, pay, tasksRes]) => {
        if (!active) return;
        setWorkload(wl);
        if (tasksRes) {
          setMyTasks(tasksRes.tasks);
        }
        const hasHero = lay.layout.content.some(
          (item) => item.type === "priority_hero",
        );
        const migratedLayout: PuckDashboardLayout = hasHero
          ? lay.layout
          : {
              ...lay.layout,
              content: [
                {
                  type: "priority_hero",
                  props: { id: "hero-migrated", title: "Priority Action" },
                },
                ...lay.layout.content,
              ],
            };
        setLayout(migratedLayout);
        setPayouts(pay);
      })
      .catch((err) => {
        if (active) {
          toast.error(
            err instanceof ApiClientError
              ? err.message
              : "Could not load studio dashboard.",
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [myProjectsOnly, showPayouts, canViewStudioWorkload, role, actorUserId]);

  const myPayout = React.useMemo(() => {
    if (!payouts) return null;
    return (
      payouts.editors.find((e) => e.userId === actorUserId) ??
      payouts.editors[0] ??
      null
    );
  }, [payouts, actorUserId]);

  const config = React.useMemo<Config<DashboardPuckProps>>(
    () => ({
      components: {
        priority_hero: {
          label: "Priority Hero",
          fields: {
            title: { type: "text", label: "Hero Label" },
          },
          defaultProps: { title: "Priority Action" },
          render: ({ title }: { title?: string }) => {
            const pendingRequests = (payouts?.requests ?? []).filter(
              (r) => r.status === "pending",
            ).length;
            const inactiveCount = workload?.summary.inactiveCount ?? 0;
            const overdueCount = workload?.summary.overdue ?? 0;
            const inReviewCount = workload?.summary.inReview ?? 0;
            const revisionCount = (workload?.clipsNeedingRevision ?? []).length;
            const activeCount = workload?.summary.activeCount ?? 0;
            const cadencePoints = (workload?.uploadCadence ?? []).map((d) => ({
              label: d.date.slice(5),
              value: d.count,
            }));

            let label = title || "Priority Action";
            let metric: string | number = 0;
            let subtitle = "All studio queues are on track.";
            let deltaLabel: string | undefined;
            let urgent = false;
            let ctaHref = "/projects";
            let ctaLabel = "Open Projects";

            if (role === "agency_owner") {
              const attentionCount =
                pendingRequests + inactiveCount + overdueCount;
              urgent = attentionCount > 0;
              label = title || "Studio Action Queue";
              metric = attentionCount;
              deltaLabel = `${pendingRequests} payouts · ${inactiveCount} inactive · ${overdueCount} overdue`;
              subtitle = urgent
                ? "Pending payouts, 48h inactivity, or overdue tasks need owner review."
                : "No pending payouts, inactivity alerts, or overdue deliverables.";
              ctaHref = pendingRequests > 0 ? "/payouts" : "/projects";
              ctaLabel = pendingRequests > 0 ? "Review Payouts" : "Open Projects";
            } else if (role === "project_manager") {
              const attentionCount = overdueCount + inactiveCount;
              urgent = attentionCount > 0;
              label = title || "Delivery & Review Queue";
              metric = urgent ? attentionCount : inReviewCount;
              deltaLabel = `${overdueCount} overdue · ${inactiveCount} inactive · ${inReviewCount} in review`;
              subtitle = urgent
                ? "Overdue tasks or 48h inactive editors need PM follow-up."
                : `${inReviewCount} deliverables currently in review.`;
            } else if (role === "editor") {
              urgent = revisionCount > 0 || overdueCount > 0;
              label =
                title ||
                (revisionCount > 0
                  ? "Clips Needing Revision"
                  : "Owed Balance");
              metric =
                revisionCount > 0
                  ? revisionCount
                  : myPayout
                    ? formatCents(myPayout.owedNowCents, myPayout.currency)
                    : "$0.00";
              deltaLabel = `${revisionCount} revisions · ${activeCount} active · ${
                myPayout
                  ? formatCents(myPayout.owedNowCents, myPayout.currency)
                  : "$0.00"
              } owed`;
              subtitle = urgent
                ? "Address requested clip revisions first to unblock client approval."
                : "No pending revisions. Keep uploading cuts or request a payout.";
              ctaHref = revisionCount > 0 ? "/projects" : "/payouts";
              ctaLabel = revisionCount > 0 ? "Review Revisions" : "Open Payouts";
            } else {
              urgent = overdueCount > 0;
              label = title || "Assigned Work";
              metric = activeCount;
              deltaLabel = `${overdueCount} overdue · ${inReviewCount} in review`;
              subtitle = urgent
                ? "Overdue assigned deliverables need attention."
                : "Active assigned tasks and upcoming deadlines.";
            }

            return (
              <PriorityHeroCard
                label={label}
                metric={metric}
                subtitle={subtitle}
                deltaLabel={deltaLabel}
                urgent={urgent}
                points={cadencePoints}
                ctaSlot={
                  <Link
                    href={ctaHref}
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-full bg-[#FACC15] px-4 py-2 text-xs font-semibold text-[#0A0A0A] transition-opacity hover:opacity-90"
                  >
                    {ctaLabel}
                  </Link>
                }
              />
            );
          },
        },
        kpi_summary: {
          label: "KPI Summary",
          fields: {
            title: { type: "text", label: "Widget Title" },
          },
          defaultProps: { title: "Studio Workload KPIs" },
          render: ({ title }: { title?: string }) => (
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-medium text-muted-foreground">
                  {title || "Studio Workload KPIs"}
                </h3>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                <KpiTileCard
                  label="Active"
                  value={workload?.summary.activeCount ?? 0}
                  accent="neutral"
                />
                <KpiTileCard
                  label="Overdue"
                  value={workload?.summary.overdue ?? 0}
                  accent="urgent"
                  deltaTone={
                    (workload?.summary.overdue ?? 0) > 0 ? "urgent" : "neutral"
                  }
                />
                <KpiTileCard
                  label="Due Soon (48h)"
                  value={workload?.summary.dueSoon ?? 0}
                  accent="amber"
                />
                <KpiTileCard
                  label="In Review"
                  value={workload?.summary.inReview ?? 0}
                  accent="neutral"
                />
                <KpiTileCard
                  label="Delivered (7d)"
                  value={workload?.summary.deliveredThisWeek ?? 0}
                  accent="green"
                  deltaTone="green"
                />
              </div>
            </section>
          ),
        },
        inactivity_alerts: {
          label: "48h Business-Hour Inactivity",
          fields: {
            title: { type: "text", label: "Widget Title" },
          },
          defaultProps: { title: "48h Business-Hour Inactivity Alerts" },
          render: ({ title }: { title?: string }) => {
            const inactive = (workload?.editors ?? []).filter(
              (e) => e.isInactive48h,
            );
            return (
              <DashboardListCard
                title={title || "48h Business-Hour Inactivity Alerts"}
                count={inactive.length}
                emptyTitle="No inactivity alerts"
                emptyDescription="All active editors logged activity within 48 business hours."
                items={inactive.map((ed) => ({
                  id: ed.userId,
                  title: ed.name,
                  subtitle: `${ed.activeCount} active task(s)`,
                  badgeLabel: `${ed.inactiveBusinessHours}h inactive`,
                  badgeTone: "amber",
                }))}
              />
            );
          },
        },
        workload_table: {
          label: "Team Workload Table",
          fields: {
            title: { type: "text", label: "Widget Title" },
          },
          defaultProps: { title: "Team Workload Breakdown" },
          render: ({ title }: { title?: string }) => (
            <section className="rounded-md border border-border bg-card p-4">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-medium text-foreground">
                  {title || "Team Workload Breakdown"}
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-border text-muted-foreground">
                    <tr>
                      <th className="py-2 pr-3 font-medium">Member</th>
                      <th className="py-2 pr-3 font-medium">Active</th>
                      <th className="py-2 pr-3 font-medium">Overdue</th>
                      <th className="py-2 pr-3 font-medium">Due Soon</th>
                      <th className="py-2 pr-3 font-medium">In Review</th>
                      <th className="py-2 pr-3 font-medium">Delivered</th>
                      <th className="py-2 font-medium">Inactive (BH)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {(workload?.editors ?? []).map((ed) => (
                      <tr key={ed.userId}>
                        <td className="py-2 pr-3 font-medium text-foreground">
                          {ed.name}
                        </td>
                        <td className="py-2 pr-3 font-mono">{ed.activeCount}</td>
                        <td className="py-2 pr-3 font-mono text-destructive">
                          {ed.overdue}
                        </td>
                        <td className="py-2 pr-3 font-mono">{ed.dueSoon}</td>
                        <td className="py-2 pr-3 font-mono">{ed.inReview}</td>
                        <td className="py-2 pr-3 font-mono">
                          {ed.deliveredThisWeek}
                        </td>
                        <td className="py-2 font-mono">
                          {ed.inactiveBusinessHours}h
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ),
        },
        upload_cadence: {
          label: "Upload Cadence (Hatched Chart)",
          fields: {
            title: { type: "text", label: "Widget Title" },
          },
          defaultProps: { title: "Workload & Delivery Mix" },
          render: ({ title }: { title?: string }) => {
            const sum = workload?.summary;
            const total = Math.max(
              1,
              (sum?.activeCount ?? 0) + (sum?.deliveredThisWeek ?? 0),
            );
            const items = [
              {
                label: "Overdue",
                value: sum?.overdue ?? 0,
                displayValue: `${Math.round(((sum?.overdue ?? 0) / total) * 100)}%`,
                tone: "urgent" as const,
              },
              {
                label: "In Review",
                value: sum?.inReview ?? 0,
                displayValue: `${Math.round(((sum?.inReview ?? 0) / total) * 100)}%`,
                tone: "amber" as const,
              },
              {
                label: "Active",
                value: sum?.activeCount ?? 0,
                displayValue: `${Math.round(((sum?.activeCount ?? 0) / total) * 100)}%`,
                tone: "neutral" as const,
              },
              {
                label: "Delivered",
                value: sum?.deliveredThisWeek ?? 0,
                displayValue: `${Math.round(((sum?.deliveredThisWeek ?? 0) / total) * 100)}%`,
                tone: "green" as const,
              },
            ];
            return (
              <HatchedBarChart
                title={title || "Workload & Delivery Mix"}
                pillLabel={myProjectsOnly ? "My Projects" : "Workspace"}
                items={items}
              />
            );
          },
        },
        clips_needing_revision: {
          label: "Clips Needing Revision",
          fields: {
            title: { type: "text", label: "Widget Title" },
          },
          defaultProps: { title: "Clips Needing Revision" },
          render: ({ title }: { title?: string }) => {
            const items = workload?.clipsNeedingRevision ?? [];
            return (
              <DashboardListCard
                title={title || "Clips Needing Revision"}
                count={items.length}
                emptyTitle="No clips needing revision"
                emptyDescription="All submitted cuts are approved or in review."
                items={items.map((item) => ({
                  id: item.taskId,
                  title: item.title,
                  subtitle: item.projectName,
                  badgeLabel: "Revision",
                  badgeTone: "urgent",
                  actionSlot: (
                    <Link
                      href={`/projects/${encodeURIComponent(item.projectId)}`}
                      className="rounded-full border border-border bg-[#141417] px-3 py-1 text-[11px] font-medium text-foreground hover:bg-accent"
                    >
                      Open
                    </Link>
                  ),
                }))}
              />
            );
          },
        },
        editor_payouts: {
          label: "Editor Payouts & Tips",
          fields: {
            title: { type: "text", label: "Widget Title" },
          },
          defaultProps: { title: "Your Payouts & Tips" },
          render: ({ title }: { title?: string }) => (
            <section className="rounded-md border border-border bg-card p-4">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="flex items-center gap-2 text-sm font-medium text-foreground">
                  <WalletIcon className="size-4 text-muted-foreground" />
                  {title || "Your Payouts & Tips"}
                </h3>
                <Button size="sm" variant="outline" asChild>
                  <Link href="/payouts">Open Payouts</Link>
                </Button>
              </div>
              {myPayout ? (
                <div className="grid grid-cols-3 gap-3 text-xs">
                  <div className="rounded border border-border bg-background/50 p-3">
                    <p className="text-muted-foreground">Owed Now</p>
                    <p className="mt-1 font-mono text-base font-medium text-foreground">
                      {formatCents(myPayout.owedNowCents, myPayout.currency)}
                    </p>
                  </div>
                  <div className="rounded border border-border bg-background/50 p-3">
                    <p className="text-muted-foreground">Approved (Month)</p>
                    <p className="mt-1 font-mono text-base font-medium text-foreground">
                      {formatCents(
                        myPayout.approvedThisMonthCents,
                        myPayout.currency,
                      )}
                    </p>
                  </div>
                  <div className="rounded border border-border bg-background/50 p-3">
                    <p className="text-muted-foreground">Tips &amp; Bonuses</p>
                    <p className="mt-1 font-mono text-base font-medium text-foreground">
                      {formatCents(myPayout.totalTipsCents, myPayout.currency)}
                    </p>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  No payout balance recorded yet.
                </p>
              )}
            </section>
          ),
        },
        storage_meter: {
          label: "Storage & Quota",
          fields: {
            title: { type: "text", label: "Widget Title" },
          },
          defaultProps: { title: "Storage & Quota" },
          render: ({ title }: { title?: string }) => {
            const usedGb =
              (workload?.storage.usedBytes ?? 0) / BYTES_PER_GB;
            const quotaGb =
              (workload?.storage.quotaBytes ?? 500 * BYTES_PER_GB) /
              BYTES_PER_GB;
            return (
              <section className="rounded-md border border-border bg-card p-4">
                <div className="mb-2 flex items-center justify-between text-xs">
                  <h3 className="text-sm font-medium text-foreground">
                    {title || "Storage & Quota"}
                  </h3>
                  <span className="font-mono text-muted-foreground">
                    {usedGb.toFixed(2)} GB / {quotaGb.toFixed(0)} GB
                  </span>
                </div>
                <LevelMeter used={usedGb} total={quotaGb} unit="GB" />
              </section>
            );
          },
        },
      },
    }),
    [workload, myPayout],
  );

  const handleSavePuckLayout = async (data: Data) => {
    setSavingLayout(true);
    try {
      const nextLayout: PuckDashboardLayout = {
        root: data.root as PuckDashboardLayout["root"],
        content: (data.content ?? []).map((item) => ({
          type: item.type as PuckDashboardLayout["content"][number]["type"],
          props: {
            ...(item.props as Record<string, unknown>),
            id: String((item.props as { id?: string })?.id ?? item.type),
          },
        })),
      };
      const res = await api.saveDashboardLayout(nextLayout);
      setLayout(res.layout);
      setCustomizing(false);
      toast.success("Dashboard layout saved.");
    } catch (err) {
      toast.error(
        err instanceof ApiClientError
          ? err.message
          : "Could not save dashboard layout.",
      );
    } finally {
      setSavingLayout(false);
    }
  };

  if (loading) {
    return <RenderBar label="Loading studio workspace" />;
  }

  const nextRevision = workload?.clipsNeedingRevision[0] ?? null;
  const upcomingDeadlines = myTasks
    .filter((t) => t.dueAt && t.systemCategory !== "approved" && t.systemCategory !== "delivered")
    .sort((a, b) => new Date(a.dueAt!).getTime() - new Date(b.dueAt!).getTime());
  const nextDeadlineTask = upcomingDeadlines[0] ?? null;
  const overdueCount = workload?.summary.overdue ?? 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {canViewStudioWorkload ? (
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={myProjectsOnly ? "secondary" : "outline"}
              onClick={() => setMyProjectsOnly((prev) => !prev)}
            >
              <SlidersHorizontalIcon className="size-3.5" />
              {myProjectsOnly ? "My Projects Only: On" : "My Projects Only: Off"}
            </Button>
            <Button type="button" size="sm" variant="outline" asChild>
              <a href={api.getWorkloadCsvUrl(myProjectsOnly)}>
                <DownloadIcon className="size-3.5" />
                Export Workload CSV
              </a>
            </Button>
          </div>
        ) : (
          <div />
        )}

        <Button
          type="button"
          size="icon-sm"
          variant={customizing ? "secondary" : "outline"}
          disabled={savingLayout}
          title={customizing ? "Exit Editor" : "Customize Dashboard"}
          aria-label={customizing ? "Exit Editor" : "Customize Dashboard"}
          onClick={() => setCustomizing((prev) => !prev)}
        >
          <LayoutGridIcon className="size-3.5" />
        </Button>
      </div>

      {customizing ? (
        <div className="overflow-hidden rounded-2xl border border-border">
          <Puck
            config={config}
            data={layout as unknown as Data}
            onPublish={handleSavePuckLayout}
          />
        </div>
      ) : role === "editor" || role === "scriptwriter" ? (
        <div className="space-y-6">
          {/* Row 1: Hero (next item to fix) + 2 KPIs (Next deadline, Amount owed for editor only) */}
          <div className="grid gap-4 lg:grid-cols-12">
            <div className="min-w-0 lg:col-span-8">
              <PriorityHeroCard
                label={
                  nextRevision
                    ? "Revision requested"
                    : overdueCount > 0
                      ? "Overdue deliverable"
                      : "Up next"
                }
                urgent={Boolean(nextRevision) || overdueCount > 0}
                headline={
                  nextRevision
                    ? nextRevision.title
                    : nextDeadlineTask
                      ? nextDeadlineTask.title
                      : "All caught up — no revisions waiting"
                }
                subtitle={
                  nextRevision
                    ? `${nextRevision.projectName} · Changes requested`
                    : nextDeadlineTask
                      ? `${nextDeadlineTask.projectName} · ${nextDeadlineTask.statusLabel}`
                      : "Your assigned work is on track."
                }
                mediaSlot={
                  nextRevision ? (
                    <div className="flex h-20 w-36 items-center justify-center rounded-xl bg-black/30">
                      <FilmIcon className="size-6 text-white/80" />
                    </div>
                  ) : undefined
                }
                ctaSlot={
                  <Link
                    href={
                      nextRevision
                        ? `/projects/${encodeURIComponent(nextRevision.projectId)}`
                        : nextDeadlineTask
                          ? `/projects/${encodeURIComponent(nextDeadlineTask.projectId)}`
                          : "/projects"
                    }
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-full bg-[#FACC15] px-4 py-2 text-xs font-semibold text-[#0A0A0A] transition-opacity hover:opacity-90"
                  >
                    {nextRevision ? "Open revision" : "Open projects"}
                  </Link>
                }
                className="h-full"
              />
            </div>

            <div
              className={
                role === "editor"
                  ? "grid min-w-0 grid-cols-2 gap-4 lg:col-span-4 lg:grid-cols-1"
                  : "grid min-w-0 grid-cols-1 gap-4 lg:col-span-4"
              }
            >
              <KpiTileCard
                label="Next deadline"
                value={
                  nextDeadlineTask?.dueAt
                    ? new Date(nextDeadlineTask.dueAt).toLocaleDateString("en-US", {
                        month: "short",
                        day: "numeric",
                      })
                    : "None"
                }
                accent={overdueCount > 0 ? "urgent" : "neutral"}
                deltaLabel={
                  overdueCount > 0
                    ? `${overdueCount} overdue`
                    : nextDeadlineTask
                      ? nextDeadlineTask.projectName
                      : "Clear"
                }
                deltaTone={overdueCount > 0 ? "urgent" : "neutral"}
              />

              {role === "editor" ? (
                <Link href="/payouts" className="block">
                  <KpiTileCard
                    label="Amount owed"
                    value={formatCents(
                      myPayout?.owedNowCents ?? 0,
                      myPayout?.currency ?? "USD",
                    )}
                    accent={(myPayout?.owedNowCents ?? 0) > 0 ? "green" : "neutral"}
                    deltaLabel={
                      (myPayout?.owedNowCents ?? 0) > 0
                        ? "Request payout"
                        : "Settled"
                    }
                    deltaTone={(myPayout?.owedNowCents ?? 0) > 0 ? "green" : "neutral"}
                    className="h-full transition-colors hover:border-foreground/20"
                  />
                </Link>
              ) : null}
            </div>
          </div>

          {/* Row 2: My tasks + Assigned projects */}
          <div className="grid gap-4 lg:grid-cols-12">
            <div className="min-w-0 lg:col-span-7">
              <DashboardListCard
                title="My tasks"
                count={myTasks.length}
                emptyTitle="No assigned tasks"
                emptyDescription="Assigned tasks will appear here."
                items={myTasks.slice(0, 6).map((task) => ({
                  id: task.id,
                  title: task.title,
                  subtitle: `${task.projectName}${
                    task.dueAt
                      ? ` · Due ${new Date(task.dueAt).toLocaleDateString("en-US", {
                          month: "short",
                          day: "numeric",
                        })}`
                      : ""
                  }`,
                  badgeLabel: task.statusLabel,
                  badgeTone:
                    task.systemCategory === "changes_requested"
                      ? ("urgent" as const)
                      : task.systemCategory === "approved" ||
                          task.systemCategory === "delivered"
                        ? ("green" as const)
                        : ("neutral" as const),
                  actionSlot: (
                    <Link
                      href={`/projects/${encodeURIComponent(task.projectId)}`}
                      className="text-xs font-medium text-[#FACC15] hover:underline"
                    >
                      Open
                    </Link>
                  ),
                }))}
              />
            </div>

            <div className="min-w-0 lg:col-span-5">
              <DashboardListCard
                title="Assigned projects"
                count={assignedProjects.length}
                emptyTitle="No assigned projects"
                emptyDescription="Projects assigned to you will appear here."
                items={assignedProjects.slice(0, 6).map((proj) => ({
                  id: proj.id,
                  title: proj.name,
                  subtitle: `${proj.openTasks} open task${proj.openTasks === 1 ? "" : "s"}${
                    proj.assignedFolders?.length
                      ? ` · ${proj.assignedFolders.length} folder${proj.assignedFolders.length === 1 ? "" : "s"}`
                      : ""
                  }`,
                  badgeLabel: proj.status === "active" ? "Active" : proj.status,
                  badgeTone: proj.status === "active" ? ("green" as const) : ("neutral" as const),
                  actionSlot: (
                    <Link
                      href={`/projects/${encodeURIComponent(proj.id)}`}
                      className="text-xs font-medium text-[#FACC15] hover:underline"
                    >
                      Open
                    </Link>
                  ),
                }))}
              />
            </div>
          </div>

          {/* Row 3: Upload cadence (small) */}
          <HatchedBarChart
            title="Upload cadence (14 days)"
            pillLabel={`${(workload?.uploadCadence ?? []).reduce((a, b) => a + b.count, 0)} uploads`}
            emptyText="No uploads in the last 14 days."
            items={(workload?.uploadCadence ?? []).slice(-6).map((d) => ({
              label: d.date.slice(5),
              value: d.count,
              tone: d.count > 0 ? ("amber" as const) : ("muted" as const),
            }))}
          />
        </div>
      ) : role === "agency_owner" || role === "project_manager" ? (
        (() => {
          const pendingRequests = (payouts?.requests ?? []).filter(
            (r) => r.status === "pending",
          );
          const inactiveEditors = (workload?.editors ?? []).filter(
            (e) => e.isInactive48h,
          );
          const inReviewCount = workload?.summary.inReview ?? 0;
          const isOwner = role === "agency_owner";
          const urgentCount = isOwner
            ? pendingRequests.length + overdueCount + inactiveEditors.length
            : overdueCount + inactiveEditors.length;

          const usedGb = (workload?.storage.usedBytes ?? 0) / BYTES_PER_GB;
          const quotaGb = Math.max(
            1,
            (workload?.storage.quotaBytes ?? BYTES_PER_GB) / BYTES_PER_GB,
          );
          const pct = Math.min(100, Math.round((usedGb / quotaGb) * 100));

          return (
            <div className="space-y-6">
              {/* Row 1: Hero (most urgent queue) + 2 KPIs (Overdue, Inactive editors) */}
              <div className="grid gap-4 lg:grid-cols-12">
                <div className="min-w-0 lg:col-span-8">
                  <PriorityHeroCard
                    label={
                      isOwner ? "Studio action queue" : "Delivery & review queue"
                    }
                    urgent={urgentCount > 0}
                    metric={urgentCount}
                    deltaLabel={
                      isOwner
                        ? `${pendingRequests.length} payouts · ${overdueCount} overdue · ${inactiveEditors.length} inactive`
                        : `${overdueCount} overdue · ${inactiveEditors.length} inactive · ${inReviewCount} in review`
                    }
                    subtitle={
                      urgentCount > 0
                        ? isOwner
                          ? "Pending payout requests, overdue tasks, or 48h inactive editors need review."
                          : "Overdue tasks or 48h inactive editors need PM follow-up."
                        : "All studio queues are clear and on schedule."
                    }
                    ctaSlot={
                      <Link
                        href={
                          isOwner && pendingRequests.length > 0
                            ? "/payouts"
                            : "/projects"
                        }
                        className="inline-flex min-h-10 items-center gap-1.5 rounded-full bg-[#FACC15] px-4 py-2 text-xs font-semibold text-[#0A0A0A] transition-opacity hover:opacity-90"
                      >
                        {isOwner && pendingRequests.length > 0
                          ? "Review payouts"
                          : "Open projects"}
                      </Link>
                    }
                    className="h-full"
                  />
                </div>

                <div className="grid min-w-0 grid-cols-2 gap-4 lg:col-span-4 lg:grid-cols-1">
                  <KpiTileCard
                    label="Overdue"
                    value={overdueCount}
                    accent={overdueCount > 0 ? "urgent" : "neutral"}
                    deltaLabel={overdueCount > 0 ? "Action needed" : "On track"}
                    deltaTone={overdueCount > 0 ? "urgent" : "neutral"}
                  />
                  <KpiTileCard
                    label="Inactive editors"
                    value={inactiveEditors.length}
                    accent={inactiveEditors.length > 0 ? "urgent" : "neutral"}
                    deltaLabel={
                      inactiveEditors.length > 0 ? "48h+ idle" : "Active"
                    }
                    deltaTone={inactiveEditors.length > 0 ? "urgent" : "neutral"}
                  />
                </div>
              </div>

              {/* Row 2: Team workload + Review queue */}
              <div className="grid gap-4 lg:grid-cols-12">
                <div className="min-w-0 lg:col-span-7">
                  <DashboardListCard
                    title="Team workload"
                    count={(workload?.editors ?? []).length}
                    emptyTitle="No team members yet"
                    emptyDescription="Invite editors and scriptwriters on Team & Clients."
                    items={(workload?.editors ?? []).slice(0, 6).map((ed) => ({
                      id: ed.userId,
                      title: ed.name,
                      subtitle: `${ed.activeCount} active · ${ed.inReview} in review · ${ed.deliveredThisWeek} delivered`,
                      badgeLabel:
                        ed.overdue > 0
                          ? `${ed.overdue} overdue`
                          : ed.isInactive48h
                            ? `${ed.inactiveBusinessHours}h idle`
                            : "On track",
                      badgeTone:
                        ed.overdue > 0 || ed.isInactive48h
                          ? ("urgent" as const)
                          : ("green" as const),
                    }))}
                  />
                </div>

                <div className="min-w-0 lg:col-span-5">
                  <DashboardListCard
                    title="Review queue"
                    count={inReviewCount}
                    emptyTitle="Review queue clear"
                    emptyDescription="Clips awaiting internal or client review appear here."
                    items={(workload?.clipsNeedingRevision ?? [])
                      .slice(0, 5)
                      .map((clip) => ({
                        id: clip.taskId,
                        title: clip.title,
                        subtitle: clip.projectName,
                        badgeLabel: "Revision",
                        badgeTone: "amber" as const,
                        actionSlot: (
                          <Link
                            href={`/projects/${encodeURIComponent(clip.projectId)}`}
                            className="text-xs font-medium text-[#FACC15] hover:underline"
                          >
                            Open
                          </Link>
                        ),
                      }))}
                  />
                </div>
              </div>

              {/* Row 3: Storage | Activity | Upload cadence */}
              <div className="grid gap-4 md:grid-cols-3">
                <section className="flex min-w-0 flex-col justify-between rounded-2xl border border-border bg-[#141417] p-4 sm:p-6">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h3 className="text-sm font-medium text-foreground">
                      Storage
                    </h3>
                    <span className="font-mono text-xs text-muted-foreground">
                      {pct}%
                    </span>
                  </div>
                  <div className="space-y-2">
                    <div className="font-mono text-2xl font-semibold text-foreground">
                      {usedGb.toFixed(2)} GB
                    </div>
                    <LevelMeter used={usedGb} total={quotaGb} unit="GB" />
                    <p className="text-xs text-muted-foreground">
                      of {quotaGb.toFixed(0)} GB plan quota
                    </p>
                  </div>
                </section>

                <DashboardListCard
                  title="Activity"
                  count={auditLogs.length}
                  emptyTitle="No recent activity"
                  emptyDescription="Workspace events will appear here."
                  items={auditLogs.slice(0, 4).map((entry) => ({
                    id: entry.id,
                    title: formatAuditActionLabel(entry.action),
                    subtitle: new Date(entry.createdAt).toLocaleDateString(
                      "en-US",
                      { month: "short", day: "numeric" },
                    ),
                  }))}
                />

                <HatchedBarChart
                  title="Upload cadence"
                  pillLabel={`${(workload?.uploadCadence ?? []).reduce((a, b) => a + b.count, 0)} uploads`}
                  emptyText="No uploads in the last 14 days."
                  items={(workload?.uploadCadence ?? []).slice(-6).map((d) => ({
                    label: d.date.slice(5),
                    value: d.count,
                    tone: d.count > 0 ? ("amber" as const) : ("muted" as const),
                  }))}
                />
              </div>
            </div>
          );
        })()
      ) : (
        <div className="space-y-6">
          <Render config={config} data={layout as unknown as Data} />
        </div>
      )}
    </div>
  );
}
