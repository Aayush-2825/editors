"use client";

import * as React from "react";
import Link from "next/link";
import { FolderIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { ICON_STROKE } from "@/lib/icon-stroke";
import type { DragProps } from "@/lib/use-drag-move";
import { ActionMenu } from "./action-menu";
import { Checkbox } from "./checkbox";
import { TonalPanel } from "./tonal-panel";

const TARGET = "[data-media-target]";
const Selectable = React.createContext({ selectable: false, selecting: false });

export interface MediaGridProps {
  "aria-label": string;
  /** Items can be selected: it is a `grid` then, whose rows have `aria-selected`. */
  selectable?: boolean;
  /** Something is selected, so every checkbox shows; before, only that of the item one points at. */
  selecting?: boolean;
  /** For `FolderItem`s: narrower columns, closer together. */
  compact?: boolean;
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
 * Pictures with 16px between them and 24px under them, in as many columns of at least 280px
 * as fit, four at most, five from 1920px.
 * Every item stays in the tab order; the arrows, Home and End also move between them.
 */
export function MediaGrid({ selectable = false, selecting = false, compact = false, children, ...rest }: MediaGridProps) {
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
        className={cn("grid", compact ? "grid-cols-folders gap-3" : "grid-cols-media gap-x-4 gap-y-6")}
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
   * Up to three pieces under the text, one under the other, each its own control or
   * label: for a video its status (`InlineSelect` or `StatusLabel`), its editor
   * (`InlineLabel person`) and its client (`InlineLabel`); for raw footage its owners.
   */
  meta?: readonly React.ReactNode[];
  /** From `useDragMove`. */
  dragProps?: DragProps;
  /**
   * A card of its own tone, for the finished work of a project: the picture, the text and,
   * under a hairline, the pieces of `meta` side by side.
   */
  tonal?: boolean;
  /** A tonal card's description, two lines of it at most. */
  note?: string | null;
} & ({ href: string; onOpen?: never } | { onOpen: () => void; href?: never }) &
  (
    | { selected: boolean; onSelectedChange: (selected: boolean) => void }
    | { selected?: never; onSelectedChange?: never }
  );

/** Picture, text, metadata. The link lies under all three lines, and the controls over it, beside it in the DOM. */
const AREA = "col-span-2 col-start-1 row-span-3 row-start-1 grid grid-cols-subgrid grid-rows-subgrid";

/** One picture with its text under it. The whole of it opens it; the ring goes around the whole. */
/** A tonal card's ring is the card's own: inside the link it would lie under the picture. */
const CARD_RING = "has-[[data-media-target]:focus-visible]:outline-2 has-[[data-media-target]:focus-visible]:outline-offset-2 has-[[data-media-target]:focus-visible]:outline-(--focus-ring)";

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
  tonal = false,
  note,
}: MediaItemProps) {
  const { selectable, selecting } = React.useContext(Selectable);
  const canSelect = selectable && onSelectedChange !== undefined;
  const cell = selectable ? "gridcell" : undefined;
  const target = {
    "data-media-target": "",
    // The ring stands 4px off, and the padding keeps it as far from the last line.
    className: cn(AREA, "text-left", tonal ? "focus-visible:outline-none" : "pb-1 outline-offset-4"),
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.key !== " " || !canSelect) return;
      event.preventDefault();
      onSelectedChange(!selected);
    },
  };
  const content = (
    <>
      {/* A tonal card's edge is the card's, so the picture brings none of its own. */}
      <span aria-hidden="true" className={cn("col-span-2 block min-w-0", tonal && "overflow-hidden rounded-t-panel [&>*]:border-0")}>
        {picture}
      </span>
      <span className={cn("flex min-w-0 flex-col pt-2", tonal && "pb-2 pl-3")}>
        {/* The whole name under the pointer, as a tile is narrow. */}
        <span title={title} className="truncate text-body-sm font-semibold text-fg-primary">
          {title}
        </span>
        {lines.map((line, index) => (
          <span key={index} className="truncate text-caption text-fg-muted">
            {line}
          </span>
        ))}
        {note ? <span className="line-clamp-2 pt-1 text-body-sm text-fg-secondary">{note}</span> : null}
      </span>
    </>
  );
  const Root = tonal ? TonalPanel : "div";
  return (
    <Root
      {...dragProps}
      {...(tonal ? { selected: canSelect && selected } : {})}
      role={selectable ? "row" : "listitem"}
      aria-selected={canSelect ? selected : undefined}
      className={cn(
        "group/media grid min-w-0 grid-cols-media-item data-[drop=over]:bg-selected",
        // Cards of one line are as tall as each other, with their last row at the foot.
        tonal ? cn("grid-rows-media-card", CARD_RING) : "content-start",
      )}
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
        <div role={cell} className={cn("col-start-2 row-start-2 self-start pt-1 pl-2", tonal && "pr-1")}>
          <ActionMenu title={title}>{menu}</ActionMenu>
        </div>
      ) : null}
      {meta.length > 0 ? (
        // Between and on the labels a click still reaches the item under them.
        <div
          role={cell}
          data-media-meta=""
          className={cn(
            "pointer-events-none col-span-2 col-start-1 row-start-3 flex min-w-0",
            tonal ? "items-center justify-between gap-2 border-t border-subtle px-3 py-1" : "flex-col items-start pt-1",
            "[&_button]:pointer-events-auto [&_select]:pointer-events-auto [&_[tabindex]]:pointer-events-auto",
          )}
        >
          {meta.map((piece, index) => (
            // A control's own padding is taken back, so that its text starts where the title does.
            <div
              key={index}
              className="flex min-h-7 max-w-full min-w-0 items-center has-[button]:-ml-1 has-[select]:-ml-1"
            >
              {piece}
            </div>
          ))}
        </div>
      ) : null}
    </Root>
  );
}

export interface FolderItemProps {
  title: string;
  /** What is in it. */
  detail: string;
  onOpen: () => void;
  menu?: React.ReactNode;
  /** Who it belongs to: a control or a label of its own, beside the name. */
  owners?: React.ReactNode;
  dragProps?: DragProps;
  selected?: boolean;
  onSelectedChange?: (selected: boolean) => void;
}

/** A folder, in one low card: what it is called and what is in it. It takes a drop as a whole. */
export function FolderItem({ title, detail, onOpen, menu, owners, dragProps, selected, onSelectedChange }: FolderItemProps) {
  const { selectable, selecting } = React.useContext(Selectable);
  const canSelect = selectable && onSelectedChange !== undefined;
  const cell = selectable ? "gridcell" : undefined;
  return (
    <TonalPanel
      {...dragProps}
      selected={canSelect && selected}
      role={selectable ? "row" : "listitem"}
      aria-selected={canSelect ? selected : undefined}
      className={cn("group/media flex min-w-0 items-center gap-1 pr-1 data-[drop=over]:bg-selected", CARD_RING)}
    >
      {canSelect ? (
        <div
          role={cell}
          className={cn(
            "relative z-10",
            !selecting && "pointer-fine:opacity-0 pointer-fine:group-focus-within/media:opacity-100 pointer-fine:group-hover/media:opacity-100",
          )}
        >
          <label className="flex min-h-control-flat min-w-control-flat items-center justify-center pointer-coarse:min-h-11 pointer-coarse:min-w-11">
            <Checkbox aria-label={`Select ${title}`} checked={selected} onCheckedChange={(checked) => onSelectedChange(checked === true)} />
          </label>
        </div>
      ) : null}
      <div role={cell} className="min-w-0 flex-1">
        <button
          type="button"
          data-media-target=""
          onClick={onOpen}
          onKeyDown={(event) => {
            if (event.key !== " " || !canSelect) return;
            event.preventDefault();
            onSelectedChange(!selected);
          }}
          className={cn("flex min-h-12 w-full min-w-0 items-center gap-2 text-left focus-visible:outline-none", canSelect ? "pl-1" : "pl-3")}
        >
          <FolderIcon aria-hidden="true" strokeWidth={ICON_STROKE} className="size-4 shrink-0 text-fg-secondary" />
          <span className="flex min-w-0 flex-col">
            <span title={title} className="truncate text-body-sm font-semibold text-fg-primary">
              {title}
            </span>
            <span className="truncate text-caption text-fg-muted">{detail}</span>
          </span>
        </button>
      </div>
      {owners ? <div role={cell}>{owners}</div> : null}
      {menu ? (
        <div role={cell}>
          <ActionMenu title={title}>{menu}</ActionMenu>
        </div>
      ) : null}
    </TonalPanel>
  );
}
