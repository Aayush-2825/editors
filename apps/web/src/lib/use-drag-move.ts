"use client";

import * as React from "react";

/** What a row, an item or a tree row takes to be dragged, or to be dropped on. */
export type DragProps = Pick<
  React.HTMLAttributes<HTMLElement>,
  "draggable" | "onDragStart" | "onDragEnd" | "onDragOver" | "onDragLeave" | "onDrop"
> & { "data-drop"?: "over" };

export interface DragMove<Item, Target> {
  /** Makes it something that can be dragged. */
  drag: (item: Item) => DragProps;
  /** Makes it a place for what is dragged. `key` is its own on the page. */
  drop: (key: string, target: Target) => DragProps;
}

/**
 * Moving by drag, with the browser's own drag and drop. A place that cannot take
 * what is dragged does not light up and refuses it. Everything that can be moved so
 * can be moved from a menu too: a drag has no keyboard.
 */
export function useDragMove<Item, Target>(
  canDrop: (item: Item, target: Target) => boolean,
  onDrop: (item: Item, target: Target) => void,
  /** What else the drag carries, for a place outside this list. */
  carry?: (item: Item, transfer: DataTransfer) => void,
): DragMove<Item, Target> {
  const dragged = React.useRef<{ item: Item } | null>(null);
  const [over, setOver] = React.useState<string | null>(null);
  return {
    drag: (item) => ({
      draggable: true,
      onDragStart: (event) => {
        event.stopPropagation();
        dragged.current = { item };
        event.dataTransfer.effectAllowed = "move";
        carry?.(item, event.dataTransfer);
      },
      onDragEnd: () => {
        dragged.current = null;
        setOver(null);
      },
    }),
    drop: (key, target) => ({
      "data-drop": over === key ? "over" : undefined,
      onDragOver: (event) => {
        if (!dragged.current || !canDrop(dragged.current.item, target)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "move";
        if (over !== key) setOver(key);
      },
      onDragLeave: (event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setOver((current) => (current === key ? null : current));
      },
      onDrop: (event) => {
        const held = dragged.current;
        if (!held || !canDrop(held.item, target)) return;
        event.preventDefault();
        event.stopPropagation();
        dragged.current = null;
        setOver(null);
        onDrop(held.item, target);
      },
    }),
  };
}
