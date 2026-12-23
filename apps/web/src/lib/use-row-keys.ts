"use client";

import * as React from "react";

const TYPES = "input, textarea, select, [contenteditable='true'], [role='dialog']";
const ROWS = "[data-row], [data-row-target]";

/** J and K move through the rows under `ref`, from anywhere on the page but a field or a dialog. */
export function useRowKeys(ref: React.RefObject<HTMLElement | null>) {
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const step = { j: 1, k: -1 }[event.key.toLowerCase()];
      if (!step || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.target instanceof Element && event.target.closest(TYPES)) return;
      if (document.querySelector("[role='dialog']")) return;
      const rows = [...(ref.current?.querySelectorAll<HTMLElement>(ROWS) ?? [])];
      if (rows.length === 0) return;
      event.preventDefault();
      const from = rows.findIndex((row) => row.contains(document.activeElement));
      // Into the list first, then along it; the ends hold.
      rows[from < 0 ? 0 : Math.max(0, Math.min(from + step, rows.length - 1))]!.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [ref]);
}
