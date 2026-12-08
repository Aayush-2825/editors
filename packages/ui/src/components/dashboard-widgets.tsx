import * as React from "react";
import { ArrowUpRightIcon, CheckCircle2Icon, FlameIcon } from "lucide-react";
import { cn } from "../lib/utils";
import { Skeleton } from "./skeleton";

export type WidgetAccentTone = "urgent" | "amber" | "green" | "neutral" | "muted";

const ACCENT_BAR_CLASSES: Record<WidgetAccentTone, string> = {
  urgent: "bg-[#E84122]",
  amber: "bg-[#FACC15]",
  green: "bg-[#34D399]",
  neutral: "bg-white",
  muted: "bg-zinc-600",
};

export interface PriorityHeroPoint {
  label: string;
  value: number;
}

export interface PriorityHeroCardProps {
  label: string;
  metric?: string | number;
  headline?: string;
  subtitle?: string;
  deltaLabel?: string;
  urgent?: boolean;
  points?: readonly PriorityHeroPoint[];
  mediaSlot?: React.ReactNode;
  ctaLabel?: string;
  onCtaClick?: () => void;
  ctaSlot?: React.ReactNode;
  loading?: boolean;
  error?: string | null;
  className?: string;
}

export function PriorityHeroCard({
  label,
  metric,
  headline,
  subtitle,
  deltaLabel,
  urgent = false,
  mediaSlot,
  ctaLabel,
  onCtaClick,
  ctaSlot,
  loading = false,
  error = null,
  className,
}: PriorityHeroCardProps) {
  if (loading) {
    return <Skeleton className={cn("h-44 w-full rounded-2xl", className)} />;
  }

  if (error) {
    return (
      <div
        className={cn(
          "rounded-2xl border border-destructive/40 bg-[#141417] p-6 text-xs text-destructive",
          className,
        )}
      >
        {error}
      </div>
    );
  }

  return (
    <section
      className={cn(
        "relative flex min-w-0 flex-col justify-between overflow-hidden rounded-2xl border p-4 transition-colors sm:p-6",
        urgent
          ? "border-[#FF7356]/40 bg-gradient-to-br from-[#EB4323] to-[#C83115] text-white"
          : "border-border bg-[#141417] text-foreground",
        className,
      )}
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-col gap-4 sm:flex-row sm:items-center">
          {mediaSlot ? (
            <div className="shrink-0">{mediaSlot}</div>
          ) : null}

          <div className="min-w-0 space-y-2">
            <div className="flex items-center gap-2">
              {urgent ? (
                <FlameIcon className="size-4 shrink-0 text-white" />
              ) : (
                <CheckCircle2Icon className="size-4 shrink-0 text-[#34D399]" />
              )}
              <span
                className={cn(
                  "text-xs font-medium",
                  urgent ? "text-white/90" : "text-muted-foreground",
                )}
              >
                {label}
              </span>
            </div>

            {headline ? (
              <h2 className="text-xl font-semibold tracking-tight sm:text-2xl">
                {headline}
              </h2>
            ) : null}

            {metric !== undefined ? (
              <div className="flex flex-wrap items-baseline gap-3">
                <span className="font-mono text-4xl font-semibold tracking-tight tabular-nums">
                  {metric}
                </span>
                {deltaLabel ? (
                  <span
                    className={cn(
                      "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium",
                      urgent
                        ? "bg-white text-[#141417]"
                        : "bg-[#34D399]/15 text-[#34D399]",
                    )}
                  >
                    {deltaLabel}
                  </span>
                ) : null}
              </div>
            ) : deltaLabel ? (
              <div>
                <span
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium",
                    urgent
                      ? "bg-white text-[#141417]"
                      : "bg-[#34D399]/15 text-[#34D399]",
                  )}
                >
                  {deltaLabel}
                </span>
              </div>
            ) : null}

            {subtitle ? (
              <p
                className={cn(
                  "text-xs",
                  urgent ? "text-white/85" : "text-muted-foreground",
                )}
              >
                {subtitle}
              </p>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {ctaSlot}
          {ctaLabel && onCtaClick ? (
            <button
              type="button"
              onClick={onCtaClick}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-full bg-[#FACC15] px-4 py-2 text-xs font-semibold text-[#0A0A0A] transition-opacity hover:opacity-90"
            >
              {ctaLabel}
              <ArrowUpRightIcon className="size-3.5" />
            </button>
          ) : null}
        </div>
      </div>
    </section>
  );
}

export interface KpiTileCardProps {
  label: string;
  value: string | number;
  accent?: WidgetAccentTone;
  deltaLabel?: string;
  deltaTone?: "green" | "urgent" | "neutral";
  loading?: boolean;
  className?: string;
}

export function KpiTileCard({
  label,
  value,
  accent = "neutral",
  deltaLabel,
  deltaTone = "neutral",
  loading = false,
  className,
}: KpiTileCardProps) {
  if (loading) {
    return <Skeleton className={cn("h-24 w-full rounded-2xl", className)} />;
  }

  return (
    <div
      className={cn(
        "flex min-w-0 flex-col justify-between rounded-2xl border border-border bg-[#141417] p-4 sm:p-6",
        className,
      )}
    >
      <div className="flex items-center gap-2">
        <span
          aria-hidden="true"
          className={cn("h-3 w-0.5 shrink-0 rounded-full", ACCENT_BAR_CLASSES[accent])}
        />
        <span className="truncate text-xs text-muted-foreground">
          {label}
        </span>
      </div>
      <div className="mt-3 flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-mono text-2xl font-semibold tracking-tight tabular-nums text-foreground">
          {value}
        </span>
        {deltaLabel ? (
          <span
            className={cn(
              "max-w-full truncate rounded-full px-2 py-0.5 text-[10px] font-medium",
              deltaTone === "green"
                ? "bg-[#34D399]/15 text-[#34D399]"
                : deltaTone === "urgent"
                  ? "bg-[#E84122]/20 text-[#FF7356]"
                  : "bg-secondary text-muted-foreground",
            )}
          >
            {deltaLabel}
          </span>
        ) : null}
      </div>
    </div>
  );
}

export interface HatchedBarItem {
  label: string;
  value: number;
  displayValue?: string;
  tone?: WidgetAccentTone;
}

export interface HatchedBarChartProps {
  title: string;
  items: readonly HatchedBarItem[];
  pillLabel?: string;
  loading?: boolean;
  emptyText?: string;
  className?: string;
}

const BAR_FILL_CLASSES: Record<WidgetAccentTone, string> = {
  urgent: "bg-[#E84122] text-white",
  amber: "bg-[#FACC15] text-[#0A0A0A]",
  green: "bg-[#34D399] text-[#0A0A0A]",
  neutral: "bg-white text-[#0A0A0A]",
  muted: "bg-zinc-600 text-white",
};

export function HatchedBarChart({
  title,
  items,
  pillLabel,
  loading = false,
  emptyText = "No distribution data yet.",
  className,
}: HatchedBarChartProps) {
  if (loading) {
    return <Skeleton className={cn("h-64 w-full rounded-2xl", className)} />;
  }

  const maxVal = Math.max(1, ...items.map((i) => i.value));

  return (
    <section
      className={cn(
        "min-w-0 rounded-2xl border border-border bg-[#141417] p-4 sm:p-6",
        className,
      )}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium text-foreground">{title}</h3>
        {pillLabel ? (
          <span className="rounded-full bg-[#1B1B1F] px-3 py-1 text-[11px] text-muted-foreground">
            {pillLabel}
          </span>
        ) : null}
      </div>

      {items.length === 0 ? (
        <p className="py-8 text-center text-xs text-muted-foreground">
          {emptyText}
        </p>
      ) : (
        <div
          className="mt-4 grid gap-3"
          style={{
            gridTemplateColumns: `repeat(${Math.min(items.length, 6)}, minmax(0, 1fr))`,
          }}
        >
          {items.slice(0, 6).map((item) => {
            const pct = Math.max(12, Math.round((item.value / maxVal) * 100));
            const tone = item.tone ?? "neutral";
            return (
              <div key={item.label} className="flex flex-col items-center gap-2">
                <div className="studio-hatch relative flex h-32 w-full items-end overflow-hidden rounded-xl bg-[#1B1B1F] p-1">
                  <div
                    className={cn(
                      "flex min-h-7 w-full items-start justify-center rounded-lg px-1.5 py-1.5 font-mono text-[11px] font-semibold transition-all",
                      BAR_FILL_CLASSES[tone],
                    )}
                    style={{ height: `${pct}%` }}
                  >
                    {item.displayValue ?? item.value}
                  </div>
                </div>
                <span className="max-w-full truncate text-[11px] text-muted-foreground">
                  {item.label}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export interface DashboardListItem {
  id: string;
  title: string;
  subtitle?: string;
  badgeLabel?: string;
  badgeTone?: WidgetAccentTone;
  actionSlot?: React.ReactNode;
}

export interface DashboardListCardProps {
  title: string;
  count?: number;
  items: readonly DashboardListItem[];
  loading?: boolean;
  error?: string | null;
  emptyTitle?: string;
  emptyDescription?: string;
  headerAction?: React.ReactNode;
  className?: string;
}

const BADGE_TONE_CLASSES: Record<WidgetAccentTone, string> = {
  urgent: "bg-[#E84122]/20 text-[#FF7356]",
  amber: "bg-[#FACC15]/20 text-[#FACC15]",
  green: "bg-[#34D399]/15 text-[#34D399]",
  neutral: "bg-secondary text-foreground",
  muted: "bg-secondary text-muted-foreground",
};

export function DashboardListCard({
  title,
  count,
  items,
  loading = false,
  error = null,
  emptyTitle = "All clear",
  emptyDescription = "Nothing needs attention right now.",
  headerAction,
  className,
}: DashboardListCardProps) {
  if (loading) {
    return <Skeleton className={cn("h-56 w-full rounded-2xl", className)} />;
  }

  return (
    <section
      className={cn(
        "min-w-0 rounded-2xl border border-border bg-[#141417] p-4 sm:p-6",
        className,
      )}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-medium text-foreground">{title}</h3>
          {typeof count === "number" ? (
            <span className="rounded-full bg-[#1B1B1F] px-2.5 py-0.5 font-mono text-[11px] text-muted-foreground">
              {count}
            </span>
          ) : null}
        </div>
        {headerAction}
      </div>

      {error ? (
        <p className="rounded-xl bg-destructive/10 p-3 text-xs text-destructive">
          {error}
        </p>
      ) : items.length === 0 ? (
        <div className="rounded-xl bg-[#1B1B1F] px-4 py-6 text-center">
          <p className="text-xs font-medium text-foreground">{emptyTitle}</p>
          <p className="mt-1 text-[11px] text-muted-foreground">
            {emptyDescription}
          </p>
        </div>
      ) : (
        <div className="divide-y divide-border/60 overflow-hidden rounded-xl bg-[#1B1B1F]">
          {items.map((item) => (
            <div
              key={item.id}
              className="flex flex-col gap-2 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <p className="truncate text-xs font-medium text-foreground">
                  {item.title}
                </p>
                {item.subtitle ? (
                  <p className="truncate text-[11px] text-muted-foreground">
                    {item.subtitle}
                  </p>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {item.badgeLabel ? (
                  <span
                    className={cn(
                      "rounded-full px-2.5 py-0.5 text-[10px] font-medium",
                      BADGE_TONE_CLASSES[item.badgeTone ?? "neutral"],
                    )}
                  >
                    {item.badgeLabel}
                  </span>
                ) : null}
                {item.actionSlot}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
