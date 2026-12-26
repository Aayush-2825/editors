"use client";

import * as React from "react";
import { XIcon } from "lucide-react";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { IconButton } from "./icon-button";

export interface SidePanelProps {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}

/**
 * The right-hand panel beside the page: 380px between 340 and 420, one hairline
 * at its left. Not modal, so the page stays usable; below 1280px use `Drawer`.
 * Render it only while it is open. It takes focus then, and gives it back when
 * it closes, unless the person has moved on.
 */
export function SidePanel({ title, onClose, children }: SidePanelProps) {
  const headingId = React.useId();
  const panel = React.useRef<HTMLElement>(null);

  // Layout effect: its cleanup runs while the panel, and the focus in it, still exist.
  React.useLayoutEffect(() => {
    const node = panel.current;
    const opener = document.activeElement;
    node?.focus();
    return () => {
      if (node?.contains(document.activeElement) && opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-labelledby={headingId}
      onKeyDown={(event) => {
        // A menu or a dialog opened from here handles its own Escape first.
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        onClose();
      }}
      className="flex h-full w-panel shrink-0 flex-col border-l border-subtle layer-drawer -outline-offset-2"
    >
      <div className="flex h-topbar shrink-0 items-center justify-between gap-4 px-4">
        <h2 id={headingId} className="truncate text-section text-fg-strong">
          {title}
        </h2>
        <IconButton
          label={`Close ${title}`}
          icon={<XIcon strokeWidth={ICON_STROKE} />}
          onClick={onClose}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">{children}</div>
    </aside>
  );
}
