"use client";

import * as React from "react";
import Link from "next/link";
import { LockIcon } from "lucide-react";
import { cn } from "@/lib/cn";

export interface ReadOnlyBannerProps {
  /** Why the workspace is read-only, from the fixed copy map. */
  reason: string;
  /** Owners get a link to Billing; leave it out for everyone else. */
  billingHref?: string;
  className?: string;
}

/** Below the top bar. Not dismissible: it states why and, for owners, where to fix it. */
export function ReadOnlyBanner({ reason, billingHref, className }: ReadOnlyBannerProps) {
  const ref = React.useRef<HTMLDivElement>(null);
  // The review screen subtracts `--banner-h` from the room it has (theme.css).
  React.useLayoutEffect(() => {
    const banner = ref.current!;
    const root = document.documentElement.style;
    const publish = () => root.setProperty("--banner-h", `${banner.offsetHeight}px`);
    publish();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(publish);
    observer?.observe(banner);
    return () => {
      observer?.disconnect();
      root.removeProperty("--banner-h");
    };
  }, []);
  return (
    <div
      ref={ref}
      role="status"
      className={cn(
        "flex items-center gap-3 border-b border-status-attention bg-status-attention-tint px-gutter py-2",
        "text-body-sm text-status-attention-fg",
        className,
      )}
    >
      <LockIcon aria-hidden="true" className="size-4 shrink-0" />
      <p className="flex-1">
        <span className="font-semibold">Read-only.</span> {reason}
      </p>
      {billingHref ? (
        <Link href={billingHref} className="font-semibold underline underline-offset-2">
          Go to Billing
        </Link>
      ) : null}
    </div>
  );
}
