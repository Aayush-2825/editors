"use client";

import * as React from "react";
import { PanelRightCloseIcon, PanelRightOpenIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { Button } from "@/components/ui/button";

export interface ContextPanelProps {
  title: string;
  children: React.ReactNode;
  /** Controlled open state; the panel owns its own when omitted. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  defaultOpen?: boolean;
}

/**
 * Right-hand context region, 340 to 420px, collapsible. From 1280px up it sits
 * beside the page; below that it is an overlay (DESIGN_SYSTEM 4.1). Used by the
 * review comments panel now and by details later.
 */
export function ContextPanel({
  title,
  children,
  open: openProp,
  onOpenChange,
  defaultOpen = true,
}: ContextPanelProps) {
  const [inner, setInner] = React.useState(defaultOpen);
  const open = openProp ?? inner;
  const set = (next: boolean) => {
    setInner(next);
    onOpenChange?.(next);
  };

  if (!open) {
    return (
      <div className="fixed right-4 bottom-4 z-30 xl:static xl:p-rail-gap">
        <Button variant="secondary" size="icon" aria-label={`Open ${title}`} onClick={() => set(true)}>
          <PanelRightOpenIcon aria-hidden="true" className="size-4" />
        </Button>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "z-40 max-xl:fixed max-xl:inset-y-0 max-xl:right-0 max-xl:w-full max-xl:max-w-105",
        "xl:sticky xl:top-0 xl:h-dvh xl:w-panel xl:shrink-0 xl:p-rail-gap",
      )}
    >
      <aside
        aria-label={title}
        className="flex h-full flex-col bg-surface transition-transform duration-200 xl:rounded-bento"
      >
        <div className="flex h-topbar shrink-0 items-center justify-between px-4">
          <h2 className="text-h3 text-fg-strong">{title}</h2>
          <Button variant="ghost" size="icon" aria-label={`Collapse ${title}`} onClick={() => set(false)}>
            <PanelRightCloseIcon aria-hidden="true" className="size-4" />
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">{children}</div>
      </aside>
    </div>
  );
}
