"use client";

import * as React from "react";

const EVENT = "codec:flag";

function read(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

/** A boolean kept in localStorage, safe for SSR (false on the server). */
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
      } catch {
        // Storage can be blocked; the toggle then lasts until reload.
      }
      window.dispatchEvent(new Event(EVENT));
    },
    [key],
  );
  return [value, set];
}
