"use client";

import * as React from "react";
import Link from "next/link";
import { CodecIcon } from "@/components/icons/codec-icons";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";
import type { NewMenuEntry } from "@/lib/nav-registry";
import { NavIcon, navLabel } from "./nav-icons";
import type { ShellNavItem } from "./types";

export interface RailProps {
  items: readonly ShellNavItem[];
  newEntries: readonly NewMenuEntry[];
  pinned: boolean;
  onPinnedChange: (next: boolean) => void;
  brand: string;
}

/** A row from edge to edge, 44px high. Its focus ring is drawn inside: the screen's edge would cut it off. */
const rowClass = (pinned: boolean, active = false) =>
  cn(
    "group/ic relative flex min-h-11 w-full items-center justify-center gap-3 text-body-sm transition-colors duration-120 -outline-offset-2",
    "hover:bg-raised hover:text-fg-strong aria-expanded:bg-raised aria-expanded:text-fg-strong",
    active ? "bg-selected font-semibold text-fg-strong hover:bg-selected" : "text-fg-secondary",
    pinned && "xl:justify-start xl:gap-4 xl:px-4",
  );

/** Labels show from 1280px (xl). Between 1024 and 1279 the rail has icons only, so the tooltip stays there. */
const tipClass = (pinned: boolean) => (pinned ? "xl:hidden" : undefined);

function Label({ pinned, children }: { pinned: boolean; children: string }) {
  return pinned ? <span className="hidden min-w-0 truncate xl:inline">{children}</span> : null;
}

/**
 * `first` is the entry level with the page's heading: a bubble beside it would lie over the
 * heading, so its own opens below, and lets the pointer through to the entry it covers.
 */
function RailLink({ item, pinned, first }: { item: ShellNavItem; pinned: boolean; first: boolean }) {
  return (
    <Tooltip
      content={item.label}
      side={first ? "bottom" : "right"}
      disableHoverableContent={first}
      contentClassName={cn(first && "pointer-events-none", tipClass(pinned))}
    >
      <Link
        href={item.href}
        aria-label={navLabel(item)}
        aria-current={item.active ? "page" : undefined}
        className={rowClass(pinned, item.active)}
      >
        {item.active ? (
          <span data-active-bar aria-hidden="true" className="absolute inset-y-2 left-0 w-0.5 bg-accent-text" />
        ) : null}
        <NavIcon item={item} />
        <Label pinned={pinned}>{item.label}</Label>
      </Link>
    </Tooltip>
  );
}

/**
 * The rail at the left (DESIGN_SYSTEM 4.1): 48px and a hairline, 208px with labels pinned
 * (from 1280px up). Hidden below 1024px, where the bottom tab bar takes over.
 *
 * It has no entries of its own. Each comes from the list (`lib/nav-registry`), in the order
 * it has there: `primary` from the top, Home first; `utility`, with Team, at the foot.
 */
export function Rail({ items, newEntries, pinned, onPinnedChange, brand }: RailProps) {
  const group = (section: ShellNavItem["section"]) =>
    items
      .filter((item) => item.section === section)
      .map((item, index) => (
        <li key={item.id}>
          <RailLink item={item} pinned={pinned} first={section === "primary" && index === 0} />
        </li>
      ));

  return (
    <nav
      aria-label="Primary"
      className={cn(
        "sticky top-0 hidden h-dvh w-12 shrink-0 flex-col border-r border-subtle bg-chrome pb-2 lg:flex",
        pinned && "xl:w-rail-expanded",
      )}
    >
      <div
        className={cn(
          "flex h-topbar shrink-0 items-center justify-center text-h3 text-fg-strong",
          pinned && "xl:justify-start xl:px-4",
        )}
        title={brand}
      >
        <span aria-hidden="true" className={cn(pinned && "xl:hidden")}>
          {brand.trim().charAt(0).toUpperCase() || "C"}
        </span>
        <span className={cn("hidden truncate", pinned && "xl:inline")}>{brand}</span>
      </div>
      <ul>{group("primary")}</ul>
      <ul className="mt-auto">
        {group("utility")}
        {newEntries.length > 0 ? (
          <li>
            <Menu>
              <Tooltip content="New" side="right" contentClassName={tipClass(pinned)}>
                <MenuTrigger aria-label="New" className={rowClass(pinned)}>
                  <CodecIcon name="create" className="shrink-0" />
                  <Label pinned={pinned}>New</Label>
                </MenuTrigger>
              </Tooltip>
              <MenuContent side="right" align="end">
                {newEntries.map((entry) => (
                  <MenuItem key={entry.id} asChild>
                    <Link href={entry.href}>{entry.label}</Link>
                  </MenuItem>
                ))}
              </MenuContent>
            </Menu>
          </li>
        ) : null}
        <li className="hidden xl:block">
          <Tooltip content="Pin labels" side="right" contentClassName={tipClass(pinned)}>
            <button
              type="button"
              aria-pressed={pinned}
              aria-label="Pin labels"
              onClick={() => onPinnedChange(!pinned)}
              className={rowClass(pinned)}
            >
              <CodecIcon name={pinned ? "rail-collapse" : "rail-expand"} className="shrink-0" />
              <Label pinned={pinned}>Collapse</Label>
            </button>
          </Tooltip>
        </li>
      </ul>
    </nav>
  );
}
