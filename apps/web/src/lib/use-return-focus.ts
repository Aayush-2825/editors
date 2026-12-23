import * as React from "react";

/**
 * Gives the focus back to what opened a dialog. Radix does so only for its own
 * trigger, and ours are mostly opened from a menu or by a button elsewhere.
 * Call `remember` when the dialog opens, before the focus moves into it.
 */
export function useReturnFocus() {
  const opener = React.useRef<HTMLElement | null>(null);
  return {
    remember: () => {
      const from = document.activeElement;
      // The item of a menu goes away with it. A menu is labelled by the button that opens it.
      const button = from?.closest('[role="menu"]')?.getAttribute("aria-labelledby");
      opener.current = button ? document.getElementById(button) : from instanceof HTMLElement ? from : null;
    },
    giveBack: (event: Event) => {
      if (event.defaultPrevented || !opener.current?.isConnected) return;
      event.preventDefault();
      opener.current.focus();
    },
  };
}
