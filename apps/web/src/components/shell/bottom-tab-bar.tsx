"use client";

import * as React from "react";
import Link from "next/link";
import { EllipsisIcon } from "lucide-react";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { cn } from "@/lib/cn";
import { ICON_STROKE } from "@/lib/icon-stroke";
import type { NewMenuEntry } from "@/lib/nav-registry";
import { NavIcon, navLabel } from "./nav-icons";
import type { ShellNavItem } from "./types";

/** One of equal cells, 44px wide at least. Its focus ring is drawn inside: the screen's edge would cut it off. */
const cellClass = (active: boolean) =>
  cn(
    "relative flex min-h-14 min-w-11 flex-1 flex-col items-center justify-center gap-1 text-caption -outline-offset-2",
    active ? "text-fg-strong" : "text-fg-secondary",
  );

const ActiveBar = () => <span data-active-bar aria-hidden="true" className="absolute inset-x-2 top-0 h-0.5 bg-accent-text" />;

const Word = ({ children }: { children: string }) => <span className="max-w-full truncate px-1">{children}</span>;

/**
 * Below 1024px the rail becomes this bar. The entries of the list that are a `tab` stand in
 * it, in their order; the others, such as Team, are under More.
 */
export function BottomTabBar({
  items,
  newEntries = [],
}: {
  items: readonly ShellNavItem[];
  /** The + New entries the server allows; they sit at the top of the More sheet. */
  newEntries?: readonly NewMenuEntry[];
}) {
  const tabs = items.filter((i) => i.tab);
  const more = items.filter((i) => !i.tab);
  const moreActive = more.some((i) => i.active);

  return (
    <nav
      aria-label="Primary mobile"
      data-bottom-bar=""
      className="fixed inset-x-0 bottom-0 z-30 flex border-t border-subtle bg-chrome pb-safe lg:hidden"
    >
      {tabs.map((item) => (
        <Link
          key={item.id}
          href={item.href}
          aria-current={item.active ? "page" : undefined}
          aria-label={navLabel(item)}
          className={cellClass(item.active)}
        >
          {item.active ? <ActiveBar /> : null}
          <NavIcon item={item} />
          <Word>{item.shortLabel}</Word>
        </Link>
      ))}
      {more.length > 0 || newEntries.length > 0 ? (
        <Menu>
          <MenuTrigger className={cellClass(moreActive)} aria-label="More">
            {moreActive ? <ActiveBar /> : null}
            <EllipsisIcon aria-hidden="true" strokeWidth={ICON_STROKE} className="size-4.5" />
            <Word>More</Word>
          </MenuTrigger>
          <MenuContent side="top" align="end">
            {newEntries.map((entry) => (
              <MenuItem key={entry.id} asChild>
                <Link href={entry.href}>{entry.label}</Link>
              </MenuItem>
            ))}
            {more.map((item) => (
              <MenuItem key={item.id} asChild>
                <Link href={item.href} aria-label={item.label} aria-current={item.active ? "page" : undefined}>
                  <span className="flex-1 truncate">{item.label}</span>
                  {item.active ? <span className="text-caption text-fg-muted">Current</span> : null}
                </Link>
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
      ) : null}
    </nav>
  );
}
