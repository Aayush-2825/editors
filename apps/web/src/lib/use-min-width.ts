import * as React from "react";

/** Whether the window is at least that wide. True on the server and where it cannot be asked. */
export function useMinWidth(px: number): boolean {
  const width = `(min-width: ${px}px)`;
  return React.useSyncExternalStore(
    React.useCallback(
      (notify) => {
        const query = window.matchMedia?.(width);
        query?.addEventListener("change", notify);
        return () => query?.removeEventListener("change", notify);
      },
      [width],
    ),
    () => window.matchMedia?.(width).matches ?? true,
    () => true,
  );
}
