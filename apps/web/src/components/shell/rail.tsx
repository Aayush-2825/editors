"use client";

import * as React from "react";
import Link from "next/link";
import { PanelLeftCloseIcon, PanelLeftOpenIcon, PlusIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { Tooltip } from "@/components/ui/tooltip";
import { NAV_ICONS } from "./nav-icons";
import { formatBadge, type ShellNavItem } from "./types";
import type { NewMenuEntry } from "@/lib/nav-registry";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./menu";

export interface RailProps {
  items: readonly ShellNavItem[];
  newEntries: readonly NewMenuEntry[];
  pinned: boolean;
  onPinnedChange: (next: boolean) => void;
  brand: string;
}

function RailLink({ item, pinned }: { item: ShellNavItem; pinned: boolean }) {
  const Icon = NAV_ICONS[item.icon];
  const badge = item.badge && item.badge > 0 ? formatBadge(item.badge) : null;
  const link = (
    <Link
      href={item.href}
      aria-label={badge ? `${item.label}, ${badge} unread` : item.label}
      aria-current={item.active ? "page" : undefined}
      className={cn(
        "group flex min-h-11 items-center gap-3 rounded-full",
        pinned ? "w-full xl:pr-3" : "w-11 justify-center",
      )}
    >
      <span
        className={cn(
          "relative flex size-10 shrink-0 items-center justify-center rounded-full transition-colors duration-120",
          item.active
            ? "bg-accent-bg text-accent-fg"
            : "text-fg-secondary group-hover:bg-raised group-hover:text-fg-primary",
        )}
      >
        <Icon aria-hidden="true" className="size-5" />
        {badge ? (
          <span
            aria-hidden="true"
            className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-status-urgent px-1 text-caption text-status-urgent-on"
          >
            {badge}
          </span>
        ) : null}
      </span>
      {pinned ? (
        <span
          className={cn(
            "hidden truncate text-body-sm font-semibold xl:inline",
            item.active ? "text-fg-strong" : "text-fg-secondary",
          )}
        >
          {item.label}
        </span>
      ) : null}
    </Link>
  );
  // Pinned labels show from 1280px (xl). Between 1024 and 1279 the rail is still icon-only,
  // so the tooltip stays and is hidden only where the label is visible.
  return (
    <Tooltip
      content={item.label}
      shortcut={item.shortcut}
      side="right"
      contentClassName={pinned ? "xl:hidden" : undefined}
    >
      {link}
    </Tooltip>
  );
}

/**
 * The floating left rail (DESIGN_SYSTEM 4.1): 64px, 208px with labels pinned
 * (from 1280px up). Hidden below 1024px, where the bottom tab bar takes over.
 */
export function Rail({ items, newEntries, pinned, onPinnedChange, brand }: RailProps) {
  const primary = items.filter((i) => i.section === "primary");
  const utility = items.filter((i) => i.section === "utility");

  const newButton = (
    <button
      type="button"
      aria-label="New"
      className={cn(
        "group flex min-h-11 items-center gap-3 rounded-full",
        pinned ? "w-full xl:pr-3" : "w-11 justify-center",
      )}
    >
      <span className="flex size-10 shrink-0 items-center justify-center rounded-full border border-control bg-raised text-fg-primary group-hover:bg-selected">
        <PlusIcon aria-hidden="true" className="size-5" />
      </span>
      {pinned ? <span className="hidden text-body-sm font-semibold text-fg-primary xl:inline">New</span> : null}
    </button>
  );

  return (
    <div className="sticky top-0 hidden h-dvh shrink-0 p-rail-gap lg:block">
      <nav
        aria-label="Primary"
        className={cn(
          "flex h-full w-rail flex-col rounded-bento bg-surface px-2.5 py-3",
          pinned && "xl:w-rail-expanded",
        )}
      >
        <div
          className={cn(
            "mb-3 flex min-h-11 items-center justify-center truncate text-h3 text-fg-strong",
            pinned && "xl:justify-start xl:px-2",
          )}
          title={brand}
        >
          <span aria-hidden="true" className={cn(pinned && "xl:hidden")}>
            {brand.trim().charAt(0).toUpperCase() || "C"}
          </span>
          <span className={cn("hidden truncate", pinned && "xl:inline")}>{brand}</span>
        </div>
        <ul className="flex flex-col gap-1">
          {primary.map((item) => (
            <li key={item.id}>
              <RailLink item={item} pinned={pinned} />
            </li>
          ))}
        </ul>
        <div className="flex-1" />
        <ul className="flex flex-col gap-1">
          {utility.map((item) => (
            <li key={item.id}>
              <RailLink item={item} pinned={pinned} />
            </li>
          ))}
          {newEntries.length > 0 ? (
            <li>
              <DropdownMenu>
                <Tooltip content="New" side="right" contentClassName={pinned ? "xl:hidden" : undefined}>
                  <DropdownMenuTrigger asChild>{newButton}</DropdownMenuTrigger>
                </Tooltip>
                <DropdownMenuContent side="right" align="end">
                  {newEntries.map((entry) => (
                    <DropdownMenuItem key={entry.id} asChild>
                      <Link href={entry.href}>{entry.label}</Link>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          ) : null}
          <li className="hidden xl:block">
            <button
              type="button"
              aria-pressed={pinned}
              aria-label="Pin labels"
              onClick={() => onPinnedChange(!pinned)}
              className={cn(
                "group flex min-h-11 items-center gap-3 rounded-full",
                pinned ? "w-full pr-3" : "w-11 justify-center",
              )}
            >
              <span className="flex size-10 shrink-0 items-center justify-center rounded-full text-fg-muted group-hover:bg-raised group-hover:text-fg-primary">
                {pinned ? (
                  <PanelLeftCloseIcon aria-hidden="true" className="size-5" />
                ) : (
                  <PanelLeftOpenIcon aria-hidden="true" className="size-5" />
                )}
              </span>
              {pinned ? <span className="text-body-sm font-semibold text-fg-muted">Collapse</span> : null}
            </button>
          </li>
        </ul>
      </nav>
    </div>
  );
}
