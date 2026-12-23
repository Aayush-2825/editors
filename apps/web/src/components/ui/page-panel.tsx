"use client";

import * as React from "react";
import { Drawer, DrawerContent } from "./drawer";
import { SidePanel, type SidePanelProps } from "./side-panel";

const WIDE = "(min-width: 1280px)";

function useIsWide(): boolean {
  return React.useSyncExternalStore(
    (notify) => {
      const query = window.matchMedia?.(WIDE);
      query?.addEventListener("change", notify);
      return () => query?.removeEventListener("change", notify);
    },
    () => window.matchMedia?.(WIDE).matches ?? true,
    () => true,
  );
}

/**
 * What opens beside a page: a side panel that stays while the page scrolls or, below
 * 1280px, a drawer over it. The last child of a flex row whose first is the page.
 */
export function PagePanel({ title, onClose, children }: SidePanelProps) {
  if (useIsWide()) {
    return (
      <div className="sticky top-topbar -mr-gutter h-below-topbar shrink-0">
        <SidePanel title={title} onClose={onClose}>
          {children}
        </SidePanel>
      </div>
    );
  }
  return (
    <Drawer open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DrawerContent title={title}>{children}</DrawerContent>
    </Drawer>
  );
}
