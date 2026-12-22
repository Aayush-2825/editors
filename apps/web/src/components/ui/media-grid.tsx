"use client";

import * as React from "react";
import Link from "next/link";
import { cn } from "@/lib/cn";
import { Checkbox } from "./checkbox";

const TARGET = "[data-media-target]";
const Selectable = React.createContext(false);

export interface MediaGridProps {
  "aria-label": string;
  /** Items can be selected: it is a `grid` then, whose rows have `aria-selected`. */
  selectable?: boolean;
  children: React.ReactNode;
}

/** How many items stand in the first line, read from the page because the width decides it. */
function columnsOf(targets: readonly HTMLElement[]): number {
  const top = targets[0]?.getBoundingClientRect().top;
  const next = targets.findIndex((target) => target.getBoundingClientRect().top !== top);
  return next < 0 ? targets.length : next;
}

/** Where a key leads from `from`, or undefined for a key that does not move. */
function destination(key: string, from: number, targets: readonly HTMLElement[]): number | undefined {
  const last = targets.length - 1;
  switch (key) {
    case "ArrowRight":
      return Math.min(from + 1, last);
    case "ArrowLeft":
      return Math.max(from - 1, 0);
    case "Home":
      return 0;
    case "End":
      return last;
    case "ArrowUp":
    case "ArrowDown": {
      const columns = columnsOf(targets);
      if (key === "ArrowUp") return from < columns ? from : from - columns;
      const inLastLine = Math.floor(from / columns) === Math.floor(last / columns);
      return inLastLine ? from : Math.min(from + columns, last);
    }
    default:
      return undefined;
  }
}

/**
 * Pictures with 16px between them, in as many columns of at least 200px as fit.
 * Every item stays in the tab order; the arrows, Home and End also move between them.
 */
export function MediaGrid({ selectable = false, children, ...rest }: MediaGridProps) {
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const targets = [...event.currentTarget.querySelectorAll<HTMLElement>(TARGET)];
    // Minus one inside a control of an item, which keeps its own keys.
    const from = targets.indexOf(event.target as HTMLElement);
    if (from < 0) return;
    const to = destination(event.key, from, targets);
    if (to === undefined) return;
    event.preventDefault();
    targets[to]?.focus();
  };
  return (
    <Selectable.Provider value={selectable}>
      <div
        role={selectable ? "grid" : "list"}
        aria-label={rest["aria-label"]}
        aria-multiselectable={selectable || undefined}
        onKeyDown={onKeyDown}
        className="grid grid-cols-media gap-4"
      >
        {children}
      </div>
    </Selectable.Provider>
  );
}

export type MediaItemProps = {
  /** A `ThumbnailFrame flat`, or what stands in for it. Not read out: what matters goes in the title or the lines. */
  picture: React.ReactNode;
  title: string;
  /** One or two more lines under the title. */
  lines?: readonly React.ReactNode[];
  /** Controls beside the text, always visible: owners, a menu. */
  trailing?: React.ReactNode;
} & ({ href: string; onOpen?: never } | { onOpen: () => void; href?: never }) &
  (
    | { selected: boolean; onSelectedChange: (selected: boolean) => void }
    | { selected?: never; onSelectedChange?: never }
  );

/** The link and the controls share these two lines and columns, side by side in the DOM. */
const AREA = "col-span-2 col-start-1 row-span-2 row-start-1 grid grid-cols-subgrid grid-rows-subgrid";

/** One picture with its text under it. The whole of it opens it; the ring goes around the whole. */
export function MediaItem({
  picture,
  title,
  lines = [],
  trailing,
  href,
  onOpen,
  selected,
  onSelectedChange,
}: MediaItemProps) {
  const selectable = React.useContext(Selectable);
  const canSelect = selectable && onSelectedChange !== undefined;
  const cell = selectable ? "gridcell" : undefined;
  const target = {
    "data-media-target": "",
    className: cn(AREA, "text-left"),
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.key !== " " || !canSelect) return;
      event.preventDefault();
      onSelectedChange(!selected);
    },
  };
  const content = (
    <>
      <span aria-hidden="true" className="col-span-2 block min-w-0">
        {picture}
        <span
          data-selection-bar=""
          className={cn("mt-1 block h-0.5", canSelect && selected && "bg-fg-strong")}
        />
      </span>
      <span className="flex min-w-0 flex-col pt-1">
        <span className="truncate text-body-sm font-semibold text-fg-primary">{title}</span>
        {lines.map((line, index) => (
          <span key={index} className="truncate text-body-sm text-fg-secondary">
            {line}
          </span>
        ))}
      </span>
    </>
  );
  return (
    <div
      role={selectable ? "row" : "listitem"}
      aria-selected={canSelect ? selected : undefined}
      className="grid min-w-0 grid-cols-media-item content-start"
    >
      <div role={cell} className={AREA}>
        {href === undefined ? (
          <button type="button" onClick={onOpen} {...target}>
            {content}
          </button>
        ) : (
          <Link href={href} {...target}>
            {content}
          </Link>
        )}
      </div>
      {canSelect ? (
        <div role={cell} className="col-span-2 col-start-1 row-start-1 m-2 self-start justify-self-end">
          <Checkbox
            aria-label={`Select ${title}`}
            checked={selected}
            onCheckedChange={(checked) => onSelectedChange(checked === true)}
          />
        </div>
      ) : null}
      {trailing ? (
        <div role={cell} className="col-start-2 row-start-2 flex items-center gap-1 self-start pt-1 pl-2">
          {trailing}
        </div>
      ) : null}
    </div>
  );
}
