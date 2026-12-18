"use client";

import * as React from "react";
import Link from "next/link";
import { MoreHorizontalIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./menu";
import { NAV_ICONS } from "./nav-icons";
import { formatBadge, type ShellNavItem } from "./types";

/** Below 1024px the rail becomes this bar: Home, Inbox, Projects, Review, More. */
export function BottomTabBar({ items }: { items: readonly ShellNavItem[] }) {
  const tabs = items.filter((i) => i.tab);
  const more = items.filter((i) => !i.tab);
  const moreActive = more.some((i) => i.active);

  const cell =
    "flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-caption";

  return (
    <nav
      aria-label="Primary"
      className="fixed inset-x-0 bottom-0 z-30 flex border-t border-subtle bg-surface pb-safe lg:hidden"
    >
      {tabs.map((item) => {
        const Icon = NAV_ICONS[item.icon];
        const badge = item.badge && item.badge > 0 ? formatBadge(item.badge) : null;
        return (
          <Link
            key={item.id}
            href={item.href}
            aria-current={item.active ? "page" : undefined}
            aria-label={badge ? `${item.label}, ${badge} unread` : item.label}
            className={cn(cell, item.active ? "text-fg-strong" : "text-fg-secondary")}
          >
            <span className="relative">
              <Icon aria-hidden="true" className="size-5" />
              {badge ? (
                <span
                  aria-hidden="true"
                  className="absolute -top-1 left-3 flex h-4 min-w-4 items-center justify-center rounded-full bg-status-urgent px-1 text-caption text-status-urgent-on"
                >
                  {badge}
                </span>
              ) : null}
            </span>
            {item.shortLabel}
          </Link>
        );
      })}
      {more.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            className={cn(cell, moreActive ? "text-fg-strong" : "text-fg-secondary")}
            aria-label="More"
          >
            <MoreHorizontalIcon aria-hidden="true" className="size-5" />
            More
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="end">
            {more.map((item) => (
              <DropdownMenuItem key={item.id} asChild>
                <Link href={item.href} aria-current={item.active ? "page" : undefined}>
                  {item.label}
                </Link>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </nav>
  );
}
