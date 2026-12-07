"use client";

import * as React from "react";
import Link from "next/link";
import { Puck, Render, type Config, type Data } from "@puckeditor/core";
import "@puckeditor/core/puck.css";
import {
  AlertTriangleIcon,
  DownloadIcon,
  LayoutGridIcon,
  SlidersHorizontalIcon,
  WalletIcon,
} from "lucide-react";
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
  LevelMeter,
  RenderBar,
  toast,
} from "@repo/ui";
import {
  api,
  ApiClientError,
  type PayoutSummaryResponse,
  type WorkloadResponse,
} from "@/lib/api-client";

type WidgetProps = { title?: string };
type DashboardPuckProps = {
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
}: StudioPuckDashboardProps) {
  const [myProjectsOnly, setMyProjectsOnly] = React.useState(false);
  const [customizing, setCustomizing] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [savingLayout, setSavingLayout] = React.useState(false);
  const [workload, setWorkload] = React.useState<WorkloadResponse | null>(null);
  const [payouts, setPayouts] = React.useState<PayoutSummaryResponse | null>(
    null,
  );
  const [layout, setLayout] = React.useState<PuckDashboardLayout>(() =>
    getDefaultDashboardLayoutForRole(role),
  );

  const showPayouts = canViewPayouts(role);

  React.useEffect(() => {
    let active = true;
    Promise.all([
      api.getWorkload(myProjectsOnly),
      api.getDashboardLayout(),
      showPayouts ? api.getPayoutSummary() : Promise.resolve(null),
    ])
      .then(([wl, lay, pay]) => {
        if (!active) return;
        setWorkload(wl);
        setLayout(lay.layout);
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
  }, [myProjectsOnly, showPayouts]);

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
        kpi_summary: {
          label: "KPI Summary",
          fields: {
            title: { type: "text", label: "Widget Title" },
          },
          defaultProps: { title: "Studio Workload KPIs" },
          render: ({ title }: { title?: string }) => (
            <section className="rounded-md border border-border bg-card p-4">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-medium text-foreground">
                  {title || "Studio Workload KPIs"}
                </h3>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                <div className="rounded border border-border bg-background/50 p-3">
                  <p className="text-[11px] text-muted-foreground">Active</p>
                  <CountNumeral
                    value={workload?.summary.activeCount ?? 0}
                    className="mt-1 text-2xl font-medium"
                  />
                </div>
                <div className="rounded border border-border bg-background/50 p-3">
                  <p className="text-[11px] text-muted-foreground">Overdue</p>
                  <CountNumeral
                    value={workload?.summary.overdue ?? 0}
                    className="mt-1 text-2xl font-medium text-destructive"
                  />
                </div>
                <div className="rounded border border-border bg-background/50 p-3">
                  <p className="text-[11px] text-muted-foreground">
                    Due Soon (48h)
                  </p>
                  <CountNumeral
                    value={workload?.summary.dueSoon ?? 0}
                    className="mt-1 text-2xl font-medium"
                  />
                </div>
                <div className="rounded border border-border bg-background/50 p-3">
                  <p className="text-[11px] text-muted-foreground">In Review</p>
                  <CountNumeral
                    value={workload?.summary.inReview ?? 0}
                    className="mt-1 text-2xl font-medium"
                  />
                </div>
                <div className="rounded border border-border bg-background/50 p-3">
                  <p className="text-[11px] text-muted-foreground">
                    Delivered (7d)
                  </p>
                  <CountNumeral
                    value={workload?.summary.deliveredThisWeek ?? 0}
                    className="mt-1 text-2xl font-medium"
                  />
                </div>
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
              <section className="rounded-md border border-border bg-card p-4">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="flex items-center gap-2 text-sm font-medium text-foreground">
                    <AlertTriangleIcon className="size-4 text-amber-400" />
                    {title || "48h Business-Hour Inactivity Alerts"}
                  </h3>
                  <CountNumeral value={inactive.length} className="text-xs" />
                </div>
                {inactive.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    All active editors have logged activity within the last 48 business hours.
                  </p>
                ) : (
                  <div className="divide-y divide-border rounded border border-border">
                    {inactive.map((ed) => (
                      <div
                        key={ed.userId}
                        className="flex items-center justify-between px-3 py-2 text-xs"
                      >
                        <span className="font-medium text-foreground">
                          {ed.name}
                        </span>
                        <span className="font-mono text-amber-400">
                          {ed.inactiveBusinessHours}h inactive ({ed.activeCount}{" "}
                          active)
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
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
          label: "Upload Cadence (14d)",
          fields: {
            title: { type: "text", label: "Widget Title" },
          },
          defaultProps: { title: "Upload Cadence (14 Days)" },
          render: ({ title }: { title?: string }) => {
            const days = workload?.uploadCadence ?? [];
            const max = Math.max(1, ...days.map((d) => d.count));
            return (
              <section className="rounded-md border border-border bg-card p-4">
                <h3 className="mb-3 text-sm font-medium text-foreground">
                  {title || "Upload Cadence (14 Days)"}
                </h3>
                <div className="grid grid-cols-14 items-end gap-1.5 h-20">
                  {days.map((d) => (
                    <div
                      key={d.date}
                      title={`${d.date}: ${d.count} upload(s)`}
                      className="flex h-full flex-col justify-end"
                    >
                      <div
                        className="w-full rounded-sm bg-primary/80 transition-all"
                        style={{
                          height: `${Math.max(10, Math.round((d.count / max) * 100))}%`,
                          opacity: d.count === 0 ? 0.2 : 1,
                        }}
                      />
                    </div>
                  ))}
                </div>
                <div className="mt-2 flex justify-between text-[10px] font-mono text-muted-foreground">
                  <span>{days[0]?.date ?? ""}</span>
                  <span>{days[days.length - 1]?.date ?? ""}</span>
                </div>
              </section>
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
              <section className="rounded-md border border-border bg-card p-4">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="text-sm font-medium text-foreground">
                    {title || "Clips Needing Revision"}
                  </h3>
                  <CountNumeral value={items.length} className="text-xs" />
                </div>
                {items.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No clips currently flagged for revision.
                  </p>
                ) : (
                  <div className="divide-y divide-border rounded border border-border">
                    {items.map((item) => (
                      <Link
                        key={item.taskId}
                        href={`/projects/${encodeURIComponent(item.projectId)}`}
                        className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/40"
                      >
                        <span className="font-medium text-foreground">
                          {item.title}
                        </span>
                        <span className="text-muted-foreground">
                          {item.projectName}
                        </span>
                      </Link>
                    ))}
                  </div>
                )}
              </section>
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
    return <RenderBar label="Loading Control Room widgets" />;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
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

        <Button
          type="button"
          size="sm"
          variant={customizing ? "secondary" : "outline"}
          disabled={savingLayout}
          onClick={() => setCustomizing((prev) => !prev)}
        >
          <LayoutGridIcon className="size-3.5" />
          {customizing ? "Exit Editor" : "Customize Dashboard"}
        </Button>
      </div>

      {customizing ? (
        <div className="overflow-hidden rounded-md border border-border">
          <Puck
            config={config}
            data={layout as unknown as Data}
            onPublish={handleSavePuckLayout}
          />
        </div>
      ) : (
        <div className="space-y-4">
          <Render config={config} data={layout as unknown as Data} />
        </div>
      )}
    </div>
  );
}
