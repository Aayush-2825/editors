import * as React from "react";
import type { Perm } from "@/lib/api-client";
import { locked, offers } from "@/lib/perm";
import { disabledCopy } from "@/lib/reason-copy";
import { MenuItem, MenuLabel } from "./menu";

export interface PermMenuEntry {
  label: string;
  onSelect: () => void;
  /** The action in `_perm` it performs. Left out for what anyone may do who sees the thing. */
  needs?: string;
  destructive?: boolean;
}

/**
 * The items of a menu, decided by the server's `_perm`: what the person may never do is
 * not there, and what only the read-only lock holds back stays, with the reason above.
 * Undefined when nothing is left, so that the button for the menu can go too.
 * `lockedReason` is for a screen that knows who is reading (`readOnlyReason`).
 */
export function permMenu(
  perm: Perm | undefined,
  entries: readonly (PermMenuEntry | false | null)[],
  lockedReason = disabledCopy("update", "read_only"),
): React.ReactNode {
  const offered = entries.filter((entry): entry is PermMenuEntry =>
    Boolean(entry && (entry.needs === undefined || offers(perm, entry.needs))),
  );
  if (offered.length === 0) return undefined;
  const isLocked = ({ needs }: PermMenuEntry) => needs !== undefined && locked(perm, needs);
  return (
    <>
      {offered.some(isLocked) ? <MenuLabel>{lockedReason}</MenuLabel> : null}
      {offered.map((entry) => (
        <MenuItem
          key={entry.label}
          disabled={isLocked(entry)}
          destructive={entry.destructive && !isLocked(entry)}
          onSelect={entry.onSelect}
        >
          {entry.label}
        </MenuItem>
      ))}
    </>
  );
}
