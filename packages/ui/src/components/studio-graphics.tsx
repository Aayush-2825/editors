"use client";

import * as React from "react";
import type { WorkspaceRole } from "@repo/shared";
import { getClipColor, getInitials } from "../lib/clip-color";
import { cn } from "../lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

/**
 * Custom 24px-grid, 1.5px-stroke geometric cinema frame + playhead mark.
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={cn("size-5", className)}
    >
      <rect
        x="3"
        y="5"
        width="18"
        height="14"
        rx="2.5"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path d="M8 5v14M16 5v14" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="12" cy="12" r="2" fill="currentColor" />
    </svg>
  );
}

/**
 * Distinct 24px-grid, 1.5px-stroke glyph per studio role so rows can be scanned by shape.
 */
export function RoleGlyph({
  role,
  className,
}: {
  role: WorkspaceRole;
  className?: string;
}) {
  const shared = {
    viewBox: "0 0 24 24",
    fill: "none",
    "aria-hidden": true as const,
    className: cn("size-4 shrink-0", className),
  };

  switch (role) {
    case "platform_admin":
      return (
        <svg {...shared}>
          <path
            d="M12 3l7 4v5c0 4.5-3 7.8-7 9-4-1.2-7-4.5-7-9V7l7-4z"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <circle cx="12" cy="12" r="2" fill="currentColor" />
        </svg>
      );
    case "agency_owner":
      return (
        <svg {...shared}>
          <path
            d="M4 17l2-9 6 4 6-4 2 9H4z"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <path d="M5 20h14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
    case "project_manager":
      return (
        <svg {...shared}>
          <rect
            x="4"
            y="5"
            width="16"
            height="14"
            rx="2"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <path
            d="M8 10h8M8 14h5"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      );
    case "editor":
      return (
        <svg {...shared}>
          <circle cx="7.5" cy="7.5" r="2.5" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="7.5" cy="16.5" r="2.5" stroke="currentColor" strokeWidth="1.5" />
          <path
            d="M9.7 9.2L19 16M9.7 14.8L19 8"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      );
    case "scriptwriter":
      return (
        <svg {...shared}>
          <path
            d="M15.5 4.5l4 4L9 19H5v-4L15.5 4.5z"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <path d="M13 7l4 4" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      );
    case "client_reviewer":
      return (
        <svg {...shared}>
          <path
            d="M2.5 12s3.5-5.5 9.5-5.5S21.5 12 21.5 12 18 17.5 12 17.5 2.5 12 2.5 12z"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <circle cx="12" cy="12" r="2.5" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      );
  }
}

export type StatusGlyphKind =
  | "two_factor_on"
  | "two_factor_off"
  | "active"
  | "read_only"
  | "suspended"
  | "pending"
  | "accepted"
  | "revoked";

const STATUS_GLYPH_META: Record<
  StatusGlyphKind,
  { label: string; colorClass: string }
> = {
  two_factor_on: {
    label: "Two-factor enabled",
    colorClass: "text-studio-success",
  },
  two_factor_off: {
    label: "Two-factor off",
    colorClass: "text-tertiary-foreground",
  },
  active: {
    label: "Active",
    colorClass: "text-studio-success",
  },
  read_only: {
    label: "Read-only",
    colorClass: "text-studio-warning",
  },
  suspended: {
    label: "Suspended",
    colorClass: "text-studio-red",
  },
  pending: {
    label: "Pending",
    colorClass: "text-studio-warning",
  },
  accepted: {
    label: "Accepted",
    colorClass: "text-studio-success",
  },
  revoked: {
    label: "Revoked",
    colorClass: "text-studio-red",
  },
};

/**
 * Icon-only status indicator with colour, aria-label, and tooltip (never a pill, never colour alone).
 */
export function StatusGlyph({
  kind,
  withTooltip = true,
  className,
}: {
  kind: StatusGlyphKind;
  withTooltip?: boolean;
  className?: string;
}) {
  const meta = STATUS_GLYPH_META[kind];

  const renderSvg = () => {
    if (kind === "two_factor_on") {
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className="size-4">
          <path
            d="M12 3l7 3v5.5c0 4.5-3 7.8-7 9.5-4-1.7-7-5-7-9.5V6l7-3z"
            fill="currentColor"
            fillOpacity="0.22"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <path
            d="M9 12l2 2 4-4"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    }
    if (kind === "two_factor_off") {
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className="size-4">
          <path
            d="M12 3l7 3v5.5c0 4.5-3 7.8-7 9.5-4-1.7-7-5-7-9.5V6l7-3z"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
        </svg>
      );
    }
    if (kind === "active" || kind === "accepted") {
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className="size-4">
          <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.5" />
          <path
            d="M8.5 12.2l2.3 2.3 4.7-4.7"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    }
    if (kind === "pending" || kind === "read_only") {
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className="size-4">
          <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.5" />
          <path
            d="M12 7.5V12l3 2"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    }
    return (
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className="size-4">
        <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.5" />
        <path
          d="M9.5 9.5l5 5M14.5 9.5l-5 5"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    );
  };

  const node = (
    <span
      role="img"
      aria-label={meta.label}
      className={cn("inline-flex items-center justify-center", meta.colorClass, className)}
    >
      {renderSvg()}
    </span>
  );

  if (!withTooltip) return node;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex">{node}</span>
      </TooltipTrigger>
      <TooltipContent>{meta.label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * Circular SVG Ring Gauge with tabular Stat number inside and <=3-word label.
 */
export function RingGauge({
  value,
  max = 100,
  unit = "%",
  label,
  accentColor = "var(--studio-success)",
  className,
}: {
  value: number;
  max?: number;
  unit?: string;
  label: string;
  accentColor?: string;
  className?: string;
}) {
  const clamped = Math.max(0, Math.min(max, value));
  const ratio = max > 0 ? clamped / max : 0;
  const r = 42;
  const circumference = 2 * Math.PI * r;
  const offset = circumference * (1 - ratio);

  return (
    <div className={cn("flex flex-col items-start gap-3", className)}>
      <div className="relative flex size-28 items-center justify-center">
        <svg viewBox="0 0 100 100" className="size-full -rotate-90" aria-hidden="true">
          <circle
            cx="50"
            cy="50"
            r={r}
            fill="none"
            stroke="var(--secondary)"
            strokeWidth="6"
          />
          <circle
            cx="50"
            cy="50"
            r={r}
            fill="none"
            stroke={accentColor}
            strokeWidth="6"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            className="transition-[stroke-dashoffset] duration-300 ease-[var(--ease-studio-out)]"
          />
        </svg>
        <div className="absolute inset-0 flex items-baseline justify-center gap-0.5 pt-9">
          <span className="studio-tabular text-[28px] leading-none font-medium tracking-[-0.03em] text-foreground">
            {Math.round(clamped)}
          </span>
          {unit ? (
            <span className="text-caption text-muted-foreground">{unit}</span>
          ) : null}
        </div>
      </div>
      <span className="text-label text-muted-foreground">{label}</span>
    </div>
  );
}

/**
 * 240-degree SVG Arc Gauge with tabular number inside and <=3-word label.
 */
export function ArcGauge({
  value,
  max,
  caption,
  label,
  accentColor = "var(--foreground)",
  className,
}: {
  value: number;
  max: number;
  caption?: string;
  label: string;
  accentColor?: string;
  className?: string;
}) {
  const clamped = Math.max(0, Math.min(max, value));
  const ratio = max > 0 ? clamped / max : 0;
  const r = 44;
  const circumference = 2 * Math.PI * r;
  const arcLength = circumference * (240 / 360);
  const dashOffset = arcLength * (1 - ratio);

  return (
    <div className={cn("flex flex-col items-start gap-2", className)}>
      <div className="relative flex h-24 w-32 items-center justify-center">
        <svg viewBox="0 0 110 92" className="size-full" aria-hidden="true">
          <circle
            cx="55"
            cy="55"
            r={r}
            fill="none"
            stroke="var(--secondary)"
            strokeWidth="6"
            strokeLinecap="round"
            strokeDasharray={`${arcLength} ${circumference}`}
            transform="rotate(150 55 55)"
          />
          <circle
            cx="55"
            cy="55"
            r={r}
            fill="none"
            stroke={accentColor}
            strokeWidth="6"
            strokeLinecap="round"
            strokeDasharray={`${arcLength} ${circumference}`}
            strokeDashoffset={dashOffset}
            transform="rotate(150 55 55)"
            className="transition-[stroke-dashoffset] duration-300 ease-[var(--ease-studio-out)]"
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center pt-3">
          <span className="studio-tabular text-[28px] leading-none font-medium tracking-[-0.03em] text-foreground">
            {clamped}
          </span>
          {caption ? (
            <span className="mt-1 text-caption text-tertiary-foreground">
              {caption}
            </span>
          ) : null}
        </div>
      </div>
      <span className="text-label text-muted-foreground">{label}</span>
    </div>
  );
}

/**
 * 3-dot connected invitation flow diagram (Sent -> Opened -> Joined).
 */
export function InviteFlowDiagram({
  stage,
  className,
}: {
  stage: "sent" | "opened" | "joined" | "revoked";
  className?: string;
}) {
  const stepIndex =
    stage === "joined" ? 2 : stage === "opened" ? 1 : stage === "sent" ? 0 : -1;

  const nodes = [
    { label: "Sent", active: stepIndex >= 0 },
    { label: "Opened", active: stepIndex >= 1 },
    { label: stage === "revoked" ? "Revoked" : "Joined", active: stepIndex >= 2 },
  ];

  return (
    <div
      className={cn("inline-flex items-center gap-2", className)}
      aria-label={`Invitation status: ${stage}`}
    >
      <svg viewBox="0 0 88 16" className="h-4 w-[88px]" aria-hidden="true">
        <line
          x1="8"
          y1="8"
          x2="44"
          y2="8"
          stroke={stepIndex >= 1 ? "var(--studio-success)" : "var(--border)"}
          strokeWidth="1.5"
        />
        <line
          x1="44"
          y1="8"
          x2="80"
          y2="8"
          stroke={stepIndex >= 2 ? "var(--studio-success)" : "var(--border)"}
          strokeWidth="1.5"
        />
        {nodes.map((node, i) => {
          const cx = 8 + i * 36;
          const isRevokedEnd = stage === "revoked" && i === 2;
          const fill = isRevokedEnd
            ? "var(--studio-red)"
            : node.active
              ? "var(--studio-success)"
              : "var(--card)";
          const stroke = isRevokedEnd
            ? "var(--studio-red)"
            : node.active
              ? "var(--studio-success)"
              : "var(--tertiary-foreground)";
          return (
            <circle
              key={node.label}
              cx={cx}
              cy="8"
              r="4"
              fill={fill}
              stroke={stroke}
              strokeWidth="1.5"
            />
          );
        })}
      </svg>
      <span className="text-caption text-muted-foreground">
        {nodes[stepIndex >= 0 ? stepIndex : 2]!.label}
      </span>
    </div>
  );
}

/**
 * Overlapping clip-coloured avatar stack for Team tiles and scope summaries.
 */
export function AvatarStack({
  items,
  max = 5,
  size = 32,
  className,
}: {
  items: Array<{ id: string; name: string }>;
  max?: number;
  size?: number;
  className?: string;
}) {
  const visible = items.slice(0, max);
  const overflow = items.length - visible.length;

  return (
    <div className={cn("flex items-center", className)}>
      <div className="flex -space-x-2">
        {visible.map((item) => {
          const clip = getClipColor(item.id);
          return (
            <span
              key={item.id}
              title={item.name}
              style={{
                width: size,
                height: size,
                backgroundColor: clip.softBg,
                color: clip.textHex,
                borderColor: "var(--card)",
              }}
              className="inline-flex items-center justify-center rounded-md border-2 text-caption font-medium ring-1 ring-inset ring-white/10"
            >
              {getInitials(item.name)}
            </span>
          );
        })}
        {overflow > 0 ? (
          <span
            style={{ width: size, height: size }}
            className="inline-flex items-center justify-center rounded-md border-2 border-card bg-secondary text-caption font-medium text-muted-foreground"
          >
            +{overflow}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/**
 * 160-240px custom 1.5px-stroke SVG empty-state illustrations.
 */
export function EmptyIllustration({
  kind,
  className,
}: {
  kind: "invitations" | "audit" | "studios" | "media";
  className?: string;
}) {
  const shared = {
    viewBox: "0 0 200 140",
    fill: "none",
    "aria-hidden": true as const,
    className: cn("h-36 w-52 text-tertiary-foreground", className),
  };

  if (kind === "invitations") {
    return (
      <svg {...shared}>
        <rect x="34" y="28" width="132" height="84" rx="8" stroke="var(--border)" strokeWidth="1.5" />
        <path d="M36 34l64 44 64-44" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        <circle cx="156" cy="36" r="14" fill="var(--card)" stroke="var(--border)" strokeWidth="1.5" />
        <path d="M156 30v12M150 36h12" stroke="var(--studio-red)" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  }

  if (kind === "audit") {
    return (
      <svg {...shared}>
        <line x1="56" y1="22" x2="56" y2="118" stroke="var(--border)" strokeWidth="1.5" />
        <circle cx="56" cy="40" r="5" fill="var(--card)" stroke="currentColor" strokeWidth="1.5" />
        <circle cx="56" cy="70" r="5" fill="var(--card)" stroke="var(--studio-red)" strokeWidth="1.5" />
        <circle cx="56" cy="100" r="5" fill="var(--card)" stroke="currentColor" strokeWidth="1.5" />
        <rect x="74" y="33" width="84" height="14" rx="4" stroke="var(--border)" strokeWidth="1.5" />
        <rect x="74" y="63" width="66" height="14" rx="4" stroke="var(--border)" strokeWidth="1.5" />
        <rect x="74" y="93" width="92" height="14" rx="4" stroke="var(--border)" strokeWidth="1.5" />
      </svg>
    );
  }

  if (kind === "media") {
    return (
      <svg {...shared}>
        <rect x="28" y="30" width="144" height="80" rx="8" stroke="var(--border)" strokeWidth="1.5" />
        <circle cx="100" cy="70" r="18" stroke="currentColor" strokeWidth="1.5" />
        <path d="M95 62l13 8-13 8V62z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        <path d="M44 100h112" stroke="var(--border)" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  }

  return (
    <svg {...shared}>
      <rect x="26" y="34" width="66" height="72" rx="8" stroke="var(--border)" strokeWidth="1.5" />
      <rect x="108" y="34" width="66" height="72" rx="8" stroke="var(--border)" strokeWidth="1.5" strokeDasharray="4 4" />
      <path d="M141 62v16M133 70h16" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}
