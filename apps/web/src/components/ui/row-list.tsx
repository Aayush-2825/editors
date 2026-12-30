"use client";

import * as React from "react";
import Link from "next/link";
import { cn } from "@/lib/cn";
import type { DragProps } from "@/lib/use-drag-move";
import { Checkbox } from "./checkbox";

const TARGET = "[data-row-target]";

export interface RowListProps {
  "aria-label": string;
  children: React.ReactNode;
  className?: string;
}

/**
 * Rows with a hairline between them, none above the first or below the last.
 * Every row stays in the tab order; Up, Down, Home and End also move between them.
 */
export function RowList({ children, className, ...rest }: RowListProps) {
  const onKeyDown = (event: React.KeyboardEvent<HTMLUListElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const targets = [...event.currentTarget.querySelectorAll<HTMLElement>(TARGET)];
    // Minus one inside a trailing control, which keeps its own keys.
    const from = targets.indexOf(event.target as HTMLElement);
    if (from < 0) return;
    const to = { ArrowDown: from + 1, ArrowUp: from - 1, Home: 0, End: targets.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    targets[to]?.focus();
  };
  return (
    <ul aria-label={rest["aria-label"]} onKeyDown={onKeyDown} className={cn("divide-y divide-subtle", className)}>
      {children}
    </ul>
  );
}

export type RowProps = {
  title: React.ReactNode;
  /** Secondary text at the right of the title. */
  meta?: React.ReactNode;
  /** More of it, before `meta`; below 1024px a second line under the title. */
  details?: React.ReactNode;
  /** A control among the details, such as a status to choose. It stands after `meta` and outside the link. */
  control?: React.ReactNode;
  /** A 16px icon, a `CodecIcon` or a small picture. */
  leading?: React.ReactNode;
  /** At most one control, always visible: usually a menu. */
  trailing?: React.ReactNode;
  /** The row that is open or chosen. */
  current?: boolean;
  /** From `useDragMove`. */
  dragProps?: DragProps;
} & (
  | { href: string; /** Beside following the link. */ onOpen?: () => void; onSelect?: never }
  | { onSelect: () => void; href?: never; onOpen?: never }
) &
  (
    | { selected: boolean; onSelectedChange: (selected: boolean) => void }
    | { selected?: never; onSelectedChange?: never }
  );

/** One line, 36 or 44px by density and never below 44px on touch, with hover from edge to edge. */
export function Row({ title, meta, details, control, leading, trailing, current = false, dragProps, href, onOpen, onSelect, selected, onSelectedChange }: RowProps) {
  const target = {
    "data-row-target": "",
    "aria-current": current || undefined,
    className: cn(
      "flex min-h-row-flat min-w-0 flex-1 items-center gap-3 px-2 text-left text-body-sm -outline-offset-2 pointer-coarse:min-h-11",
      details ? "max-lg:flex-wrap max-lg:gap-y-1 max-lg:py-2" : null,
    ),
  };
  const content = (
    <>
      {leading ? <span className="shrink-0 text-fg-secondary [&>.lucide]:size-4">{leading}</span> : null}
      <span className={cn("min-w-0 flex-1 truncate", current ? "text-fg-strong" : "text-fg-primary")}>{title}</span>
      {details ? <span className="min-w-0 text-fg-secondary max-lg:order-last max-lg:basis-full lg:shrink-0">{details}</span> : null}
      {meta ? <span className="shrink-0 text-fg-secondary">{meta}</span> : null}
    </>
  );
  return (
    <li
      {...dragProps}
      className={cn(
        "group/ic relative flex items-center data-[drop=over]:bg-selected",
        current
          ? "bg-selected before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-accent-text"
          : "hover:bg-raised",
      )}
    >
      {onSelectedChange ? (
        <label className="flex shrink-0 items-center justify-center pl-2 pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:pl-0">
          <Checkbox
            aria-label={typeof title === "string" ? `Select ${title}` : "Select"}
            checked={selected}
            onCheckedChange={(checked) => onSelectedChange(checked === true)}
          />
        </label>
      ) : null}
      {href === undefined ? (
        <button type="button" onClick={onSelect} {...target}>
          {content}
        </button>
      ) : (
        <Link href={href} onClick={onOpen} {...target}>
          {content}
        </Link>
      )}
      {control ? <div className="flex shrink-0 items-center px-2">{control}</div> : null}
      {trailing}
    </li>
  );
}
