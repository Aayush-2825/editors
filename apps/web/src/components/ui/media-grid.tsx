"use client";

import * as React from "react";
import Link from "next/link";
import { cn } from "@/lib/cn";
import type { DragProps } from "@/lib/use-drag-move";
import { ActionMenu } from "./action-menu";
import { Checkbox } from "./checkbox";

const TARGET = "[data-media-target]";
const Selectable = React.createContext({ selectable: false, selecting: false });

export interface MediaGridProps {
  "aria-label": string;
  /** Items can be selected: it is a `grid` then, whose rows have `aria-selected`. */
  selectable?: boolean;
  /** Something is selected, so every checkbox shows; before, only that of the item one points at. */
  selecting?: boolean;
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
export function MediaGrid({ selectable = false, selecting = false, children, ...rest }: MediaGridProps) {
  const mode = React.useMemo(() => ({ selectable, selecting }), [selectable, selecting]);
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
    <Selectable.Provider value={mode}>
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
  /** One or two more lines of text under the title. */
  lines?: readonly React.ReactNode[];
  /** `MenuItem`s. They open from one icon button at the right of the title. */
  menu?: React.ReactNode;
  /**
   * Up to three pieces under the text, each its own control or label: for a video its
   * status (`InlineSelect` or `StatusLabel`), its editor (`InlineSelect person` or
   * `InlineLabel person`) and, where the page does not say it, its client
   * (`InlineLabel`); for raw footage its owners. Never one string with dots.
   */
  meta?: readonly React.ReactNode[];
  /** From `useDragMove`. */
  dragProps?: DragProps;
} & ({ href: string; onOpen?: never } | { onOpen: () => void; href?: never }) &
  (
    | { selected: boolean; onSelectedChange: (selected: boolean) => void }
    | { selected?: never; onSelectedChange?: never }
  );

/** Picture, text, metadata. The link lies under all three lines, and the controls over it, beside it in the DOM. */
const AREA = "col-span-2 col-start-1 row-span-3 row-start-1 grid grid-cols-subgrid grid-rows-subgrid";

/** One picture with its text under it. The whole of it opens it; the ring goes around the whole. */
export function MediaItem({
  picture,
  title,
  lines = [],
  menu,
  meta = [],
  dragProps,
  href,
  onOpen,
  selected,
  onSelectedChange,
}: MediaItemProps) {
  const { selectable, selecting } = React.useContext(Selectable);
  const canSelect = selectable && onSelectedChange !== undefined;
  const cell = selectable ? "gridcell" : undefined;
  const target = {
    "data-media-target": "",
    // The ring stands 4px off, and the padding keeps it as far from the last line.
    className: cn(AREA, "pb-1 text-left outline-offset-4"),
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
      </span>
      <span className="flex min-w-0 flex-col pt-2">
        <span className="truncate text-body-sm font-semibold text-fg-primary">{title}</span>
        {lines.map((line, index) => (
          <span key={index} className="truncate text-caption text-fg-muted">
            {line}
          </span>
        ))}
      </span>
    </>
  );
  return (
    <div
      {...dragProps}
      role={selectable ? "row" : "listitem"}
      aria-selected={canSelect ? selected : undefined}
      className="group/media grid min-w-0 grid-cols-media-item content-start data-[drop=over]:bg-selected"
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
        <div
          role={cell}
          className={cn(
            "relative z-10 col-span-2 col-start-1 row-start-1 m-2 self-start justify-self-end pointer-coarse:m-0",
            // Only out of sight, never out of reach: the keyboard finds it, and a finger always sees it.
            !selecting &&
              "pointer-fine:opacity-0 pointer-fine:group-focus-within/media:opacity-100 pointer-fine:group-hover/media:opacity-100",
          )}
        >
          {/* A label, so that all of the 44px selects, not only the checkbox in it. */}
          <label className="flex items-center justify-center pointer-coarse:min-h-11 pointer-coarse:min-w-11">
            <Checkbox
              aria-label={`Select ${title}`}
              checked={selected}
              onCheckedChange={(checked) => onSelectedChange(checked === true)}
            />
          </label>
        </div>
      ) : null}
      {menu ? (
        <div role={cell} className="col-start-2 row-start-2 self-start pt-1 pl-2">
          <ActionMenu title={title}>{menu}</ActionMenu>
        </div>
      ) : null}
      {meta.length > 0 ? (
        // Between and on the labels a click still reaches the item under them.
        <div
          role={cell}
          data-media-meta=""
          className={cn(
            "pointer-events-none col-span-2 col-start-1 row-start-3 flex min-w-0 flex-wrap items-center gap-x-3 pt-1",
            "[&_button]:pointer-events-auto [&_select]:pointer-events-auto [&_[tabindex]]:pointer-events-auto",
          )}
        >
          {meta.map((piece, index) => (
            // The first control's own padding is taken back, so that its text starts where the title does.
            <div
              key={index}
              className={cn(
                "flex min-h-control-flat max-w-full min-w-0 items-center",
                index === 0 && "has-[button]:-ml-1 has-[select]:-ml-1",
              )}
            >
              {piece}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
