"use client";

import * as React from "react";
import { cn } from "@repo/ui";
import { SvgTimelineReel } from "./svg-reel";

export interface AuthFrameProps {
  title: string;
  subtitle?: string;
  workspaceSlug?: string | null;
  children: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
}

export function AuthFrame({
  title,
  subtitle,
  children,
  footer,
  className,
}: AuthFrameProps) {
  return (
    <div className="relative flex min-h-dvh w-full max-w-full flex-col overflow-x-hidden bg-background text-foreground lg:flex-row">
      {/* Desktop Left 55%: SVG Timeline Reel + Program Monitor */}
      <aside
        aria-hidden="true"
        className="hidden lg:block lg:w-[55%] lg:shrink-0 border-r border-border bg-background"
      >
        <SvgTimelineReel />
      </aside>

      {/* Mobile Top 120px Reel Strip */}
      <div className="h-[120px] w-full shrink-0 border-b border-border bg-background lg:hidden">
        <SvgTimelineReel compact />
      </div>

      {/* Right 45%: Full-opacity flat form panel (never dimmed) */}
      <main className="flex min-w-0 flex-1 flex-col justify-center bg-background px-4 py-8 opacity-100 sm:px-10 lg:w-[45%] lg:px-12">
        <div
          className={cn(
            "mx-auto flex w-full max-w-[380px] flex-col gap-6 opacity-100",
            className,
          )}
        >
          <div className="flex flex-col gap-1.5">
            <h1 className="text-title text-foreground">{title}</h1>
            {subtitle ? (
              <p className="text-body text-muted-foreground">{subtitle}</p>
            ) : null}
          </div>

          <div>{children}</div>

          {footer ? (
            <div className="pt-1 text-caption text-muted-foreground">
              {footer}
            </div>
          ) : null}
        </div>
      </main>
    </div>
  );
}
