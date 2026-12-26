"use client";

import * as React from "react";
import { controlOf, useSingleKeys } from "@/lib/use-single-keys";

const ROWS = "[data-row], [data-row-target]";

/** The rows that J and K move through. */
export const rowsIn = (element: HTMLElement | null) => [...(element?.querySelectorAll<HTMLElement>(ROWS) ?? [])];

/**
 * J and K move through the rows under `ref`, from a row or from where no control has the
 * focus. `onDone` is E on a row, by its place. Like every single key they can be turned off.
 */
export function useRowKeys(ref: React.RefObject<HTMLElement | null>, onDone?: (index: number) => void) {
  const done = React.useEffectEvent((index: number) => onDone?.(index));
  const hasDone = onDone !== undefined;
  const [isOn] = useSingleKeys();
  React.useEffect(() => {
    if (!isOn) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      const step = { j: 1, k: -1 }[key];
      if ((!step && !(hasDone && key === "e")) || event.altKey || event.ctrlKey || event.metaKey) return;
      if (document.querySelector("[role='dialog']")) return;
      const rows = rowsIn(ref.current);
      if (rows.length === 0) return;
      const from = rows.findIndex((row) => row === document.activeElement);
      // A row is a link or a button itself, and the one place where these keys belong to it.
      if (from < 0 && controlOf(event.target)) return;
      if (!step) {
        // Held down it would clear the list.
        if (from < 0 || event.repeat) return;
        event.preventDefault();
        return done(from);
      }
      event.preventDefault();
      // Into the list first, then along it; the ends hold.
      rows[from < 0 ? 0 : Math.max(0, Math.min(from + step, rows.length - 1))]!.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [ref, hasDone, isOn]);
}
