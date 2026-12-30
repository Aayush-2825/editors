import * as React from "react";
import { cn } from "@/lib/cn";

export type PageFrameVariant = "reading" | "workspace" | "studio" | "dashboard";

/**
 * The four widths of a page (DESIGN_SYSTEM 4.4), so that no screen picks its own. `reading` is
 * narrow and stands in the middle of the space left of its rail; `dashboard` stops at 1440px.
 */
const VARIANTS: Record<PageFrameVariant, string> = {
  reading: "mx-auto flex max-w-reading flex-col",
  workspace: "flex flex-col",
  studio: "flex h-full min-h-0 overflow-hidden",
  // One column, two from 1024px, three from 1440px.
  dashboard: "mx-auto grid max-w-dashboard grid-cols-1 content-start items-start gap-x-12 gap-y-6 lg:grid-cols-2 wide:grid-cols-3",
};

/** Billing's own split: the work takes three parts (`xl:col-span-3`), what is beside it two. */
const SPLIT = "mx-auto grid max-w-dashboard grid-cols-1 content-start items-start gap-x-12 gap-y-6 xl:grid-cols-5";

export type PageFrameProps = React.HTMLAttributes<HTMLDivElement> &
  (
    | { variant: "dashboard"; split?: boolean; rail?: never }
    | { variant: "reading" | "studio"; rail?: React.ReactNode; split?: never }
    | { variant: "workspace"; rail?: never; split?: never }
  );

export function PageFrame({ variant, split, rail, className, children, ...props }: PageFrameProps) {
  const frame = (
    <div
      {...props}
      data-frame={variant}
      className={cn("w-full min-w-0", split ? SPLIT : VARIANTS[variant], variant === "studio" && rail ? "flex-1" : null, className)}
    >
      {children}
    </div>
  );
  if (!rail) return frame;
  return (
    <div className={cn("flex w-full min-w-0", variant === "studio" ? "h-full min-h-0" : "items-start gap-6 max-lg:flex-col")}>
      {frame}
      <div
        data-frame-rail=""
        className={cn(
          "w-studio-rail shrink-0",
          // A studio's rail is docked: 340px, 380 from 1900px.
          variant === "studio" ? "min-h-0 overflow-y-auto border-l border-subtle" : "max-lg:w-full",
        )}
      >
        {rail}
      </div>
    </div>
  );
}
