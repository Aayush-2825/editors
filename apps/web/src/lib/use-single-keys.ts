"use client";

import { usePersistedFlag } from "@/components/shell/use-persisted-flag";

/**
 * Whether one key alone, such as J or Space, does something (WCAG 2.1.4). On until it is
 * turned off, and then off for every page in this browser: speech input types such keys by
 * accident. It says nothing about who is signed in, so it outlives a session.
 */
export function useSingleKeys(): [isOn: boolean, setIsOn: (isOn: boolean) => void] {
  const [isOff, setIsOff] = usePersistedFlag("codec.single-keys.off");
  return [!isOff, (isOn) => setIsOff(!isOn)];
}

const CONTROLS = [
  "input, textarea, select, button, summary, a[href], audio, video[controls]",
  ["dialog", "menu", "listbox", "grid", "tree", "button", "link", "textbox", "combobox", "checkbox", "radio", "switch", "slider", "spinbutton", "tab"]
    .map((role) => `[role="${role}"]`)
    .join(", "),
].join(", ");

/** The control or field that a key was pressed in, which one key alone is never taken from. */
export function controlOf(target: EventTarget | null): Element | null {
  if (!(target instanceof Element)) return null;
  // True inside any editable host, however `contenteditable` is spelled.
  if (target instanceof HTMLElement && target.isContentEditable) return target;
  return target.closest(CONTROLS);
}
