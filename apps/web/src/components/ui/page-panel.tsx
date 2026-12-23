"use client";

import { useMinWidth } from "@/lib/use-min-width";
import { Drawer, DrawerContent } from "./drawer";
import { SidePanel, type SidePanelProps } from "./side-panel";

/**
 * What opens beside a page: a side panel that stays while the page scrolls or, below
 * 1280px, a drawer over it. The last child of a flex row whose first is the page.
 */
export function PagePanel({ title, onClose, children }: SidePanelProps) {
  if (useMinWidth(1280)) {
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
