"use client";

/**
 * Space, `,` `.`, the arrows, C and J K L. Nothing is taken from a text field, a modified
 * keystroke, a dialog, or a control that already used the key. The single characters are not
 * taken from any control, and can be turned off (WCAG 2.1.4); the arrows are none.
 */
import * as React from "react";
import { controlOf, useSingleKeys } from "@/lib/use-single-keys";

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

function belongsElsewhere(event: KeyboardEvent, hasSingleKeys: boolean): boolean {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return true;
  if (event.key.length === 1) return !hasSingleKeys || controlOf(event.target) !== null;
  const target = event.target;
  if (!(target instanceof Element)) return false;
  // True inside any editable host, however `contenteditable` is spelled.
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  if (target.closest("textarea, select, [role='dialog'], input:not([type='range'])")) return true;
  // The scrubber moves itself with them.
  return target.matches("input[type='range']");
}

export function usePlayerKeys(keys: PlayerKeys) {
  const [hasSingleKeys] = useSingleKeys();
  const latest = React.useRef({ keys, hasSingleKeys });
  React.useEffect(() => {
    latest.current = { keys, hasSingleKeys };
  });
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (belongsElsewhere(event, latest.current.hasSingleKeys)) return;
      const command = commandFor(event.key, latest.current.keys);
      if (!command) return;
      event.preventDefault();
      command();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
