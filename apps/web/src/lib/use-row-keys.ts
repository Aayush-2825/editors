"use client";

import * as React from "react";

const TYPES = "input, textarea, select, [contenteditable='true'], [role='dialog'], [role='menu']";
const ROWS = "[data-row], [data-row-target]";

/** The rows that J and K move through. */
export const rowsIn = (element: HTMLElement | null) => [...(element?.querySelectorAll<HTMLElement>(ROWS) ?? [])];

/**
 * J and K move through the rows under `ref`, from anywhere on the page but a field, a menu
 * or a dialog. `onDone` is E on a row, or on a control beside it, by the row's place.
 */
export function useRowKeys(ref: React.RefObject<HTMLElement | null>, onDone?: (index: number) => void) {
  const done = React.useEffectEvent((index: number) => onDone?.(index));
  const hasDone = onDone !== undefined;
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      const step = { j: 1, k: -1 }[key];
      if ((!step && !(hasDone && key === "e")) || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.target instanceof Element && event.target.closest(TYPES)) return;
      if (document.querySelector("[role='dialog']")) return;
      const rows = rowsIn(ref.current);
      if (rows.length === 0) return;
      const from = rows.findIndex((row) => row.contains(document.activeElement));
      if (!step) {
        const at = from < 0 ? rows.findIndex((row) => row.closest("li")?.contains(document.activeElement)) : from;
        // Held down it would clear the list.
        if (at < 0 || event.repeat) return;
        event.preventDefault();
        return done(at);
      }
      event.preventDefault();
      // Into the list first, then along it; the ends hold.
      rows[from < 0 ? 0 : Math.max(0, Math.min(from + step, rows.length - 1))]!.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [ref, hasDone]);
}
