import * as React from "react";
import { cn } from "@/lib/cn";

/**
 * Concentric radius rule (DESIGN_SYSTEM 2.5): a child's radius is the parent's
 * minus the padding between them, never below 4. `bento` is for top-level page
 * cards with at least 20px padding.
 */
export function Card({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("rounded-bento bg-surface p-5 shadow-(--shadow-card)", className)}
      {...props}
    />
  );
}

export type WellRadius = "well" | "tile" | "sm";

const WELL_RADIUS: Record<WellRadius, string> = {
  well: "rounded-well",
  tile: "rounded-tile",
  sm: "rounded-sm",
};

export interface WellProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Use `tile` or `sm` when nested inside a Card or another Well. */
  radius?: WellRadius;
}

/** Inner well: Kanban cards, tiles inside a card. */
export function Well({ radius = "well", className, ...props }: WellProps) {
  return (
    <div
      className={cn("bg-raised p-3", WELL_RADIUS[radius], className)}
      {...props}
    />
  );
}
