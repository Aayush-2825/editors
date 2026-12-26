"use client";

import * as React from "react";
import type { NewMenuEntry } from "@/lib/nav-registry";
import { BottomTabBar } from "./bottom-tab-bar";
import { Rail } from "./rail";
import { Sidebar, SidebarToggle, useSidebar, type SidebarContent } from "./sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { UploadTray } from "@/components/uploads/upload-tray";
import { MAIN_ID, SkipLink } from "./skip-link";
import { TopBar, type AvatarMenuProps } from "./top-bar";
import type { ShellCrumb, ShellNavItem } from "./types";
import { usePersistedFlag } from "./use-persisted-flag";

export interface AppShellProps {
  /** Workspace name inside tenant routes; "Codec Studio" on auth pages and the control plane. */
  brand: string;
  items: readonly ShellNavItem[];
  newEntries?: readonly NewMenuEntry[];
  breadcrumbs?: readonly ShellCrumb[];
  /** Per-user key for the pin-labels choice. */
  pinKey: string;
  /** Opens the search dialog. Cmd or Ctrl+K calls it too. */
  onSearch?: () => void;
  menu?: AvatarMenuProps | null;
  /** Existing page-level controls rendered in the top bar. */
  headerActions?: React.ReactNode;
  /** Below the top bar, full width: the read-only banner goes here. */
  banner?: React.ReactNode;
  /** At the left of the page: a drawer below 1024px. */
  sidebar?: SidebarContent;
  /** The context-panel slot: pass a ContextPanel. */
  contextPanel?: React.ReactNode;
  /** `compact` inside the staff app (default). */
  density?: "compact" | "comfortable";
  children: React.ReactNode;
}

/** The staff App shell: rail, top bar, content, context-panel slot, bottom tab bar. */
export function AppShell({
  brand,
  items,
  newEntries = [],
  breadcrumbs = [],
  pinKey,
  onSearch,
  menu,
  headerActions,
  banner,
  sidebar,
  contextPanel,
  density = "compact",
  children,
}: AppShellProps) {
  const [pinned, setPinned] = usePersistedFlag(`codec.rail.pinned.${pinKey}`);

  const sidebarState = useSidebar(pinKey, sidebar?.collapse);

  React.useEffect(() => {
    if (!onSearch) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        onSearch();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onSearch]);

  return (
    <TooltipProvider>
    <div data-density={density} className="flex min-h-dvh bg-canvas text-fg-primary">
      <SkipLink />
      <Rail
        items={items}
        newEntries={newEntries}
        pinned={pinned}
        onPinnedChange={setPinned}
        brand={brand}
      />
      <div className="flex min-w-0 flex-1 flex-col pb-14 lg:pb-0">
        <TopBar
          brand={brand}
          breadcrumbs={breadcrumbs}
          start={sidebar ? <SidebarToggle name={sidebar.name} state={sidebarState} /> : undefined}
          onSearch={onSearch}
          actions={headerActions}
          menu={menu}
        />
        {banner}
        <div className="flex min-h-0 flex-1">
          {sidebar ? <Sidebar {...sidebar} state={sidebarState} /> : null}
          <main id={MAIN_ID} tabIndex={-1} className="min-w-0 flex-1 px-gutter pb-6 -outline-offset-2">
            {children}
          </main>
          {contextPanel}
        </div>
        <UploadTray />
      </div>
      <BottomTabBar items={items} newEntries={newEntries} />
    </div>
    </TooltipProvider>
  );
}
