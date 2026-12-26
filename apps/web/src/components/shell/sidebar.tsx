"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import { PanelLeftIcon } from "lucide-react";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { IconButton } from "@/components/ui/icon-button";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { usePersistedFlag } from "./use-persisted-flag";

export interface SidebarContent {
  /** The heading of the drawer. */
  title: string;
  /** What it is, inside a sentence: "the project tree". */
  name: string;
  content: React.ReactNode;
  /** Whether it was put away, when the page keeps that itself. */
  collapse?: { collapsed: boolean; onChange: (collapsed: boolean) => void };
}

/** `userKey` is an id: without a `collapse`, whether someone put it away is kept in the browser for each person. */
export function useSidebar(userKey: string, collapse?: SidebarContent["collapse"]) {
  const pathname = usePathname();
  const [putAway, setPutAway] = usePersistedFlag(`codec.sidebar.hidden.${userKey}`);
  // Open for one address, so that following a link in it closes it.
  const [openAt, setOpenAt] = React.useState<string | null>(null);
  return {
    hidden: collapse?.collapsed ?? putAway,
    setHidden: collapse?.onChange ?? setPutAway,
    drawerOpen: openAt !== null && openAt === pathname,
    setDrawerOpen: (open: boolean) => setOpenAt(open ? pathname : null),
  };
}

type SidebarState = ReturnType<typeof useSidebar>;

/** The button in the top bar: it opens the drawer below 1024px, and hides or shows the sidebar above. */
export function SidebarToggle({ name, state }: { name: string; state: SidebarState }) {
  const icon = <PanelLeftIcon strokeWidth={ICON_STROKE} />;
  return (
    <>
      <span className="lg:hidden">
        <IconButton label={`Open ${name}`} aria-haspopup="dialog" aria-expanded={state.drawerOpen} icon={icon} onClick={() => state.setDrawerOpen(true)} />
      </span>
      <span className="max-lg:hidden">
        <IconButton
          label={`${state.hidden ? "Show" : "Hide"} ${name}`}
          aria-expanded={!state.hidden}
          icon={icon}
          onClick={() => state.setHidden(!state.hidden)}
        />
      </span>
    </>
  );
}

/** 240px at the left of the page with its own scroll, or a drawer below 1024px. */
export function Sidebar({ title, content, state }: SidebarContent & { state: SidebarState }) {
  return (
    <>
      {state.hidden ? null : (
        <aside aria-label={title} className="sticky top-topbar h-below-topbar w-60 shrink-0 overflow-y-auto border-r border-subtle bg-chrome py-2 max-lg:hidden">
          {content}
        </aside>
      )}
      <Drawer open={state.drawerOpen} onOpenChange={state.setDrawerOpen}>
        <DrawerContent side="left" title={title}>
          {content}
        </DrawerContent>
      </Drawer>
    </>
  );
}
