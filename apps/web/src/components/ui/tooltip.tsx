"use client";

import * as React from "react";
import { Tooltip as TooltipPrimitive } from "radix-ui";
import { cn } from "@/lib/cn";

/** Tooltips open after 300ms of hover or on keyboard focus (DESIGN_SYSTEM 4.1). */
export function TooltipProvider({ children }: { children: React.ReactNode }) {
  return (
    <TooltipPrimitive.Provider delayDuration={300} skipDelayDuration={150}>
      {children}
    </TooltipPrimitive.Provider>
  );
}

export interface TooltipProps {
  content: React.ReactNode;
  /** Optional shortcut shown after the content. */
  shortcut?: string;
  side?: "top" | "right" | "bottom" | "left";
  /** Extra classes on the bubble, for example `xl:hidden` where the label is already visible. */
  contentClassName?: string;
  children: React.ReactElement;
}

/** Needs the one TooltipProvider that the app, portal, platform and guest shells mount. */
export function Tooltip({ content, shortcut, side = "top", contentClassName, children }: TooltipProps) {
  return (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side={side}
          sideOffset={8}
          className={cn(
            "z-50 flex max-w-72 items-center gap-2 rounded-control border border-control layer-floating px-3 py-1.5",
            "text-body-sm text-fg-primary",
            contentClassName,
          )}
        >
          <span>{content}</span>
          {shortcut ? (
            <kbd className="font-mono text-caption text-fg-muted">{shortcut}</kbd>
          ) : null}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}
