"use client";

import * as React from "react";
import { cn } from "@/lib/cn";

/** Skeletons appear only after 150ms (DESIGN_SYSTEM 7). */
export const SKELETON_DELAY_MS = 150;

export function useAfterDelay(ms: number): boolean {
  const [ready, setReady] = React.useState(ms <= 0);
  React.useEffect(() => {
    if (ms <= 0) return;
    const id = setTimeout(() => setReady(true), ms);
    return () => clearTimeout(id);
  }, [ms]);
  return ready;
}

export interface SkeletonProps extends React.HTMLAttributes<HTMLDivElement> {
  delayMs?: number;
}

/** Give it the dimensions of the thing it stands in for. */
export function Skeleton({ delayMs = SKELETON_DELAY_MS, className, ...props }: SkeletonProps) {
  const ready = useAfterDelay(delayMs);
  return (
    <div
      aria-hidden="true"
      data-ready={ready}
      className={cn(
        "animate-pulse rounded-tile bg-raised transition-opacity duration-120",
        ready ? "opacity-100" : "opacity-0",
        className,
      )}
      {...props}
    />
  );
}

export function SkeletonRows({
  rows = 5,
  className,
}: {
  rows?: number;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-2", className)} role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-row w-full" />
      ))}
    </div>
  );
}

/** The review page while it loads: stage, transport, then the side panel. */
export function PlayerSkeleton() {
  return (
    <div className="flex flex-col gap-4 lg:flex-row" role="status" aria-label="Loading video">
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <Skeleton className="aspect-video w-full" />
        <Skeleton className="h-row w-full" />
      </div>
      <Skeleton className="h-72 w-full lg:w-88" />
    </div>
  );
}
