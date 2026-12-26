"use client";

import * as React from "react";
import { PanelRightCloseIcon, PanelRightOpenIcon } from "lucide-react";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { IconButton } from "@/components/ui/icon-button";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { useMinWidth } from "@/lib/use-min-width";

export interface ContextPanelProps {
  title: string;
  children: React.ReactNode;
  /** Controlled open state; the panel owns its own when omitted. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  defaultOpen?: boolean;
  /**
   * Lets go of what the panel shows, such as the chosen task. Where the panel covers the page,
   * closing it does that instead of hiding it, so that the same thing can be chosen again.
   */
  onDismiss?: () => void;
}

/**
 * Right-hand context region, 340 to 420px, collapsible. From 1280px up it sits
 * beside the page; below that it covers it, and is a dialog then: the focus goes in,
 * stays, and returns (DESIGN_SYSTEM 4.1). Beside the page it takes no focus by itself.
 */
export function ContextPanel({ title, children, open: openProp, onOpenChange, defaultOpen = true, onDismiss }: ContextPanelProps) {
  const [inner, setInner] = React.useState(defaultOpen);
  const isBeside = useMinWidth(1280);
  const panelId = React.useId();
  const toggle = React.useRef<HTMLButtonElement>(null);
  const panel = React.useRef<HTMLElement>(null);
  const isToggled = React.useRef(false);
  const open = openProp ?? inner;
  const set = (next: boolean) => {
    // The button that was pressed goes away with the press; its counterpart takes the focus.
    isToggled.current = isBeside;
    setInner(next);
    onOpenChange?.(next);
  };
  React.useEffect(() => {
    if (isToggled.current) toggle.current?.focus();
    isToggled.current = false;
  }, [open]);

  // Where the focus was before it went into the panel: it returns there when the page takes the panel away.
  const cameFrom = React.useRef<Element | null>(null);
  // Layout effect: its cleanup runs while the panel, and the focus in it, still exist.
  React.useLayoutEffect(() => {
    const [place, from] = [panel, cameFrom];
    from.current = document.activeElement;
    return () => {
      if (!place.current?.contains(document.activeElement)) return;
      if (from.current instanceof HTMLElement && from.current.isConnected) from.current.focus();
    };
  }, []);

  const opener = (
    <div className="fixed right-4 bottom-18 z-30 lg:bottom-4 xl:static xl:p-rail-gap">
      <IconButton
        ref={toggle}
        variant="secondary"
        label={`Open ${title}`}
        aria-expanded={open}
        icon={<PanelRightOpenIcon strokeWidth={ICON_STROKE} />}
        onClick={() => set(true)}
      />
    </div>
  );

  if (!isBeside && onDismiss) {
    // There while something is chosen, also when it was collapsed beside the page before.
    return (
      <Drawer open onOpenChange={onDismiss}>
        <DrawerContent title={title}>{children}</DrawerContent>
      </Drawer>
    );
  }
  if (!isBeside) {
    return (
      <>
        {opener}
        <Drawer open={open} onOpenChange={set}>
          <DrawerContent title={title}>{children}</DrawerContent>
        </Drawer>
      </>
    );
  }
  if (!open) return opener;

  return (
    <div className="z-40 xl:sticky xl:top-0 xl:h-dvh xl:w-panel xl:shrink-0 xl:p-rail-gap">
      <aside
        ref={panel}
        id={panelId}
        aria-label={title}
        onFocus={({ currentTarget, relatedTarget }) => {
          if (relatedTarget && !currentTarget.contains(relatedTarget)) cameFrom.current = relatedTarget;
        }}
        className="flex h-full flex-col bg-surface xl:rounded-bento"
      >
        <div className="flex h-topbar shrink-0 items-center justify-between px-4">
          <h2 className="text-h3 text-fg-strong">{title}</h2>
          <IconButton
            ref={toggle}
            label={`Collapse ${title}`}
            aria-expanded
            aria-controls={panelId}
            icon={<PanelRightCloseIcon strokeWidth={ICON_STROKE} />}
            onClick={() => set(false)}
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">{children}</div>
      </aside>
    </div>
  );
}
