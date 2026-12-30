import * as React from "react";
import { cn } from "@/lib/cn";

export type PageFrameVariant = "reading" | "workspace" | "studio" | "dashboard";

/**
 * The width of a page, so that no screen picks its own. Only `reading` is
 * narrower than the space it has, and it stands in the middle of it.
 */
const VARIANTS: Record<PageFrameVariant, string> = {
  reading: "mx-auto flex max-w-3xl flex-col",
  workspace: "flex flex-col",
  studio: "flex h-full min-h-0",
  // Five parts once there is room: the work takes three (`xl:col-span-3`), what is beside it two.
  dashboard: "grid grid-cols-1 content-start items-start gap-x-12 gap-y-6 xl:grid-cols-5",
};

export function PageFrame({ variant, className, ...props }: React.HTMLAttributes<HTMLDivElement> & { variant: PageFrameVariant }) {
  return <div {...props} data-frame={variant} className={cn("w-full min-w-0", VARIANTS[variant], className)} />;
}
