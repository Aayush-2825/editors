"use client";

import * as React from "react";
import { getClipColor, CLIP_COLORS } from "../lib/clip-color";
import { cn } from "../lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

/**
 * 1. LevelMeter: 20-segment audio-style LED ladder with peak-hold tick & scale marks.
 * Zones: 0-70% green, 70-90% amber, >90% red. Dim (#262626) at 0.
 */
export function LevelMeter({
  used,
  total,
  unit = "GB",
  orientation = "vertical",
  className,
}: {
  used: number;
  total: number;
  unit?: string;
  orientation?: "vertical" | "horizontal";
  className?: string;
}) {
  const segments = 20;
  const ratio = total > 0 ? Math.max(0, Math.min(1, used / total)) : 0;
  const activeCount = Math.round(ratio * segments);
  const [animatedCount, setAnimatedCount] = React.useState(0);

  React.useEffect(() => {
    const prefersReduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (prefersReduced) {
      setAnimatedCount(activeCount);
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      setAnimatedCount(activeCount);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeCount]);

  const getSegmentColor = (indexFromZero: number, isLit: boolean) => {
    if (!isLit) return "#262626";
    const pct = ((indexFromZero + 1) / segments) * 100;
    if (pct > 90) return "var(--studio-red)";
    if (pct > 70) return "var(--studio-warning)";
    return "var(--studio-success)";
  };

  if (orientation === "horizontal") {
    return (
      <div
        role="meter"
        aria-label={`Storage ${used} of ${total} ${unit}`}
        aria-valuenow={used}
        aria-valuemin={0}
        aria-valuemax={total}
        className={cn("flex w-full flex-col gap-2", className)}
      >
        <div className="relative flex w-full items-center gap-[3px]">
          {Array.from({ length: segments }).map((_, idx) => {
            const lit = idx < animatedCount;
            const isPeak = idx === (animatedCount > 0 ? animatedCount - 1 : 0);
            return (
              <div key={idx} className="relative flex-1">
                <div
                  style={{ backgroundColor: getSegmentColor(idx, lit) }}
                  className="h-3 w-full rounded-[2px] transition-colors duration-300 ease-[var(--ease-studio-out)]"
                />
                {isPeak ? (
                  <span
                    aria-hidden="true"
                    className="absolute -top-1 bottom-[-4px] left-1/2 w-0.5 -translate-x-1/2 bg-foreground"
                  />
                ) : null}
              </div>
            );
          })}
        </div>
        <div className="flex justify-between font-mono text-caption studio-tabular text-tertiary-foreground">
          <span>0%</span>
          <span>50%</span>
          <span>100%</span>
        </div>
      </div>
    );
  }

  // Vertical ladder (index 19 at top, index 0 at bottom)
  const ticks = [
    { label: "100", top: "0%" },
    { label: "75", top: "25%" },
    { label: "50", top: "50%" },
    { label: "25", top: "75%" },
    { label: "0", top: "100%" },
  ];

  return (
    <div
      role="meter"
      aria-label={`Storage ${used} of ${total} ${unit}`}
      aria-valuenow={used}
      aria-valuemin={0}
      aria-valuemax={total}
      className={cn("inline-flex items-stretch gap-2.5", className)}
    >
      <div className="relative flex flex-col-reverse gap-[3px]">
        {Array.from({ length: segments }).map((_, idx) => {
          const lit = idx < animatedCount;
          const isPeak = idx === (animatedCount > 0 ? animatedCount - 1 : 0);
          return (
            <div key={idx} className="relative">
              <div
                style={{
                  backgroundColor: getSegmentColor(idx, lit),
                  transitionDelay: lit ? `${idx * 18}ms` : "0ms",
                }}
                className="h-[6px] w-6 rounded-[1.5px] transition-colors duration-300 ease-[var(--ease-studio-out)]"
              />
              {isPeak ? (
                <span
                  aria-hidden="true"
                  className="absolute top-1/2 -right-1.5 h-0.5 w-1 -translate-y-1/2 bg-foreground"
                />
              ) : null}
            </div>
          );
        })}
      </div>

      <div className="relative w-7 select-none">
        {ticks.map((t) => (
          <span
            key={t.label}
            style={{ top: t.top }}
            className="studio-tabular absolute left-0 -translate-y-1/2 font-mono text-[12px] leading-none text-tertiary-foreground"
          >
            {t.label}
          </span>
        ))}
      </div>
    </div>
  );
}

/**
 * 2. MemberFrameStrip: 16:9 frames (28px wide, 4px gap, wraps after 12 with +n).
 * Filled with member's clip colour when 2FA is on, hollow hairline when off.
 */
export function MemberFrameStrip({
  members,
  className,
}: {
  members: Array<{ id: string; name: string; twoFactorEnabled: boolean }>;
  className?: string;
}) {
  const visible = members.slice(0, 12);
  const overflow = members.length - visible.length;
  const enabledCount = members.filter((m) => m.twoFactorEnabled).length;

  return (
    <div
      aria-label={`${enabledCount} of ${members.length} members have two-factor`}
      className={cn("flex flex-wrap items-center gap-1", className)}
    >
      {visible.map((m) => {
        const clip = getClipColor(m.id);
        return (
          <Tooltip key={m.id}>
            <TooltipTrigger asChild>
              <span
                tabIndex={0}
                aria-label={`${m.name}: two-factor ${m.twoFactorEnabled ? "on" : "off"}`}
                style={
                  m.twoFactorEnabled
                    ? { backgroundColor: clip.hex, borderColor: clip.hex }
                    : undefined
                }
                className={cn(
                  "inline-block h-4 w-7 rounded-[2px] border transition-transform duration-150 hover:scale-105 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                  m.twoFactorEnabled
                    ? "border-transparent"
                    : "border-border bg-transparent",
                )}
              />
            </TooltipTrigger>
            <TooltipContent>
              {m.name} · 2FA {m.twoFactorEnabled ? "on" : "off"}
            </TooltipContent>
          </Tooltip>
        );
      })}
      {overflow > 0 ? (
        <span className="inline-flex h-4 min-w-7 items-center justify-center rounded-[2px] border border-border bg-secondary px-1 font-mono text-[12px] studio-tabular text-muted-foreground">
          +{overflow}
        </span>
      ) : null}
    </div>
  );
}

/**
 * 3. InviteTimeline: Three 40px clip blocks (Sent, Opened, Joined) on a hairline track.
 */
export function InviteTimeline({
  stage,
  clipId,
  className,
}: {
  stage: "sent" | "opened" | "joined" | "revoked";
  clipId?: string;
  className?: string;
}) {
  const clip = getClipColor(clipId ?? "invite");
  const currentIdx =
    stage === "joined" ? 2 : stage === "opened" ? 1 : stage === "sent" ? 0 : -1;
  const labels = ["Sent", "Opened", stage === "revoked" ? "Revoked" : "Joined"];

  return (
    <div
      aria-label={`Invitation progress: ${stage}`}
      className={cn("inline-flex items-center gap-2.5", className)}
    >
      <div className="relative flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-border"
        />
        {labels.map((label, idx) => {
          const isPast = currentIdx > idx;
          const isCurrent = currentIdx === idx;
          const isRevoked = stage === "revoked" && idx === 2;
          return (
            <Tooltip key={label}>
              <TooltipTrigger asChild>
                <span
                  style={
                    isPast || isCurrent
                      ? { backgroundColor: clip.hex, borderColor: clip.hex }
                      : isRevoked
                        ? {
                            backgroundColor: "rgba(217, 45, 39, 0.2)",
                            borderColor: "var(--studio-red)",
                          }
                        : undefined
                  }
                  className={cn(
                    "relative z-10 inline-block h-2.5 w-10 rounded-[2px] border",
                    !isPast && !isCurrent && !isRevoked
                      ? "border-border bg-card"
                      : "",
                  )}
                >
                  {isCurrent || isRevoked ? (
                    <span
                      aria-hidden="true"
                      className="absolute -top-1 bottom-[-4px] right-0 w-0.5 bg-studio-red"
                    />
                  ) : null}
                </span>
              </TooltipTrigger>
              <TooltipContent>{label}</TooltipContent>
            </Tooltip>
          );
        })}
      </div>
      <span className="text-caption text-muted-foreground">
        {stage === "revoked" ? "Revoked" : labels[Math.max(0, currentIdx)]}
      </span>
    </div>
  );
}

/**
 * 4. RenderBar: 24-segment progress bar with mono frame counter, replacing spinners.
 */
export function RenderBar({
  progress,
  indeterminate = false,
  label,
  className,
}: {
  progress?: number;
  indeterminate?: boolean;
  label?: string;
  className?: string;
}) {
  const segments = 24;
  const [tick, setTick] = React.useState(0);

  React.useEffect(() => {
    if (!indeterminate) return;
    const prefersReduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (prefersReduced) {
      setTick(12);
      return;
    }
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      setTick((prev) => (prev + 1) % segments);
    }, 65);
    return () => window.clearInterval(timer);
  }, [indeterminate]);

  const filled = indeterminate
    ? tick
    : Math.round(Math.max(0, Math.min(100, progress ?? 0)) * (segments / 100));

  return (
    <div
      role="progressbar"
      aria-label={label ?? "Rendering"}
      aria-valuenow={indeterminate ? undefined : Math.round(progress ?? 0)}
      aria-valuemin={0}
      aria-valuemax={100}
      className={cn("flex w-full items-center gap-2.5", className)}
    >
      <div className="flex flex-1 items-center gap-[2px]">
        {Array.from({ length: segments }).map((_, idx) => {
          const active = indeterminate
            ? idx >= tick - 3 && idx <= tick
            : idx < filled;
          return (
            <span
              key={idx}
              className={cn(
                "h-1.5 flex-1 rounded-[1px] transition-colors duration-100",
                active ? "bg-studio-red" : "bg-[#262626]",
              )}
            />
          );
        })}
      </div>
      <span className="studio-tabular shrink-0 font-mono text-caption text-muted-foreground">
        {String(filled).padStart(2, "0")}/{segments}
      </span>
    </div>
  );
}

/**
 * 5. FilmLeader: 160-240px SVG circle with crosshair and sweeping line.
 */
export function FilmLeader({
  size = 180,
  className,
}: {
  size?: number;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 200 200"
      fill="none"
      aria-hidden="true"
      style={{ width: size, height: size }}
      className={cn("text-tertiary-foreground", className)}
    >
      <circle cx="100" cy="100" r="82" stroke="var(--border)" strokeWidth="1.5" />
      <circle cx="100" cy="100" r="56" stroke="var(--border)" strokeWidth="1.5" />
      <line x1="100" y1="10" x2="100" y2="190" stroke="var(--border)" strokeWidth="1.5" />
      <line x1="10" y1="100" x2="190" y2="100" stroke="var(--border)" strokeWidth="1.5" />
      <g className="origin-center animate-[spin_4s_linear_infinite] motion-reduce:animate-none">
        <line
          x1="100"
          y1="100"
          x2="100"
          y2="18"
          stroke="var(--studio-red)"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </g>
      <circle cx="100" cy="100" r="4" fill="var(--background)" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

/**
 * 6. ColourBars: 8 clip colours as a 4px strip (used at most once per screen).
 */
export function ColourBars({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn("flex h-1 w-full overflow-hidden rounded-full", className)}
    >
      {CLIP_COLORS.map((clip) => (
        <span
          key={clip.key}
          style={{ backgroundColor: clip.hex }}
          className="h-full flex-1"
        />
      ))}
    </div>
  );
}

/**
 * 7. CountNumeral: Zero-padded tabular numeral in Geist Mono (03, 01).
 */
export function CountNumeral({
  value,
  pad = 2,
  className,
}: {
  value: number;
  pad?: number;
  className?: string;
}) {
  return (
    <span className={cn("studio-tabular font-mono", className)}>
      {String(Math.max(0, Math.floor(value))).padStart(pad, "0")}
    </span>
  );
}
