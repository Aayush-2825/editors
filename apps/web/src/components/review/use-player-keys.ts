"use client";

/**
 * Space, `,` `.`, the arrows, C and J K L. Nothing is taken from a text field, a
 * modified keystroke, a dialog, or a control that already used the key.
 */
import * as React from "react";

export interface PlayerKeys {
  toggle: () => void;
  step: (direction: 1 | -1) => void;
  seekBy: (seconds: number) => void;
  shuttle: (direction: 1 | -1) => void;
  stop: () => void;
  compose: () => void;
}

function commandFor(key: string, keys: PlayerKeys): (() => void) | null {
  switch (key.length === 1 ? key.toLowerCase() : key) {
    case " ":
      return keys.toggle;
    case ",":
      return () => keys.step(-1);
    case ".":
      return () => keys.step(1);
    case "ArrowLeft":
      return () => keys.seekBy(-5);
    case "ArrowRight":
      return () => keys.seekBy(5);
    case "j":
      return () => keys.shuttle(-1);
    case "k":
      return keys.stop;
    case "l":
      return () => keys.shuttle(1);
    case "c":
      return keys.compose;
    default:
      return null;
  }
}

function belongsElsewhere(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return true;
  const target = event.target;
  if (!(target instanceof Element)) return false;
  // True inside any editable host, however `contenteditable` is spelled.
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  if (target.closest("textarea, select, [role='dialog'], input:not([type='range'])")) return true;
  // The scrubber moves itself with the arrows.
  if (target.matches("input[type='range']")) return event.key.startsWith("Arrow");
  return (event.key === " " || event.key === "Enter") && target.closest("button, a") !== null;
}

export function usePlayerKeys(keys: PlayerKeys) {
  const latest = React.useRef(keys);
  React.useEffect(() => {
    latest.current = keys;
  });
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (belongsElsewhere(event)) return;
      const command = commandFor(event.key, latest.current);
      if (!command) return;
      event.preventDefault();
      command();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
