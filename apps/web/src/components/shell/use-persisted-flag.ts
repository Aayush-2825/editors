"use client";

import * as React from "react";

const EVENT = "codec:flag";

/** What storage would not take, until the page is loaded again. Only the yes or no of each key. */
const unsaved = new Map<string, boolean>();

function read(key: string): boolean {
  const kept = unsaved.get(key);
  if (kept !== undefined) return kept;
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

/** A boolean kept in localStorage, or until reload where that is blocked. Safe for SSR (false on the server). */
export function usePersistedFlag(key: string): [boolean, (next: boolean) => void] {
  const subscribe = React.useCallback((notify: () => void) => {
    window.addEventListener(EVENT, notify);
    window.addEventListener("storage", notify);
    return () => {
      window.removeEventListener(EVENT, notify);
      window.removeEventListener("storage", notify);
    };
  }, []);
  const value = React.useSyncExternalStore(
    subscribe,
    () => read(key),
    () => false,
  );
  const set = React.useCallback(
    (next: boolean) => {
      try {
        window.localStorage.setItem(key, next ? "1" : "0");
        unsaved.delete(key);
      } catch {
        // Blocked or full.
        unsaved.set(key, next);
      }
      window.dispatchEvent(new Event(EVENT));
    },
    [key],
  );
  return [value, set];
}
