import * as React from "react";
import { type BadgeProps } from "./badge";
import { cn } from "../lib/utils";

export type StudioStatusKind =
  | "active"
  | "past_due"
  | "read_only"
  | "suspended"
  | "pending"
  | "paid"
  | "waived"
  | "accepted"
  | "revoked"
  | "expired"
  | "verified"
  | "unverified"
  | "enabled"
  | "disabled";

const STATUS_META: Record<
  StudioStatusKind,
  { label: string; variant: BadgeProps["variant"]; dotClass: string }
> = {
  active: {
    label: "Active",
    variant: "success",
    dotClass: "bg-studio-success",
  },
  past_due: {
    label: "Past due",
    variant: "warning",
    dotClass: "bg-studio-warning",
  },
  read_only: {
    label: "Read-only",
    variant: "warning",
    dotClass: "bg-studio-warning",
  },
  suspended: {
    label: "Suspended",
    variant: "destructive",
    dotClass: "bg-studio-red",
  },
  pending: {
    label: "Pending",
    variant: "warning",
    dotClass: "bg-studio-warning",
  },
  paid: {
    label: "Paid",
    variant: "success",
    dotClass: "bg-studio-success",
  },
  waived: {
    label: "Waived",
    variant: "info",
    dotClass: "bg-studio-info",
  },
  accepted: {
    label: "Accepted",
    variant: "success",
    dotClass: "bg-studio-success",
  },
  revoked: {
    label: "Revoked",
    variant: "destructive",
    dotClass: "bg-studio-red",
  },
  expired: {
    label: "Expired",
    variant: "secondary",
    dotClass: "bg-muted-foreground",
  },
  verified: {
    label: "Verified",
    variant: "success",
    dotClass: "bg-studio-success",
  },
  unverified: {
    label: "Unverified",
    variant: "warning",
    dotClass: "bg-studio-warning",
  },
  enabled: {
    label: "Enabled",
    variant: "success",
    dotClass: "bg-studio-success",
  },
  disabled: {
    label: "Disabled",
    variant: "secondary",
    dotClass: "bg-muted-foreground",
  },
};

export interface StatusBadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  status: StudioStatusKind;
  label?: string;
}

export function StatusBadge({
  status,
  label,
  className,
  ...props
}: StatusBadgeProps) {
  const meta = STATUS_META[status];

  return (
    <span
      data-slot="status-badge"
      data-status={status}
      className={cn(
        "inline-flex items-center gap-2 text-xs font-medium text-foreground whitespace-nowrap",
        className,
      )}
      {...props}
    >
      <span
        aria-hidden="true"
        className={cn("size-1.5 shrink-0 rounded-full", meta.dotClass)}
      />
      <span>{label ?? meta.label}</span>
    </span>
  );
}
