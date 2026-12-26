"use client";

import * as React from "react";
import { KeyboardIcon } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { useSingleKeys } from "@/lib/use-single-keys";

/** What the keys do, and whether they do it at all. */
export type Shortcut = readonly [keys: string, does: string];

export const ROW_SHORTCUTS: readonly Shortcut[] = [
  ["J", "Next row"],
  ["K", "Previous row"],
];
export const INBOX_SHORTCUTS: readonly Shortcut[] = [...ROW_SHORTCUTS, ["E", "Mark the focused row as done"]];
export const PLAYER_SHORTCUTS: readonly Shortcut[] = [
  ["Space", "Play or pause"],
  [", and .", "One frame back or forward"],
  ["J, K, L", "Play back, stop, play forward"],
  ["C", "Write a comment"],
];
const PLAYER_WHEN = "They work while no button, link or field has the focus.";
/** A row is a link or a button itself, and the one of those in which they work. */
export const ROWS_WHEN = "J and K work on a focused row, and while no other button, link or field has the focus.";
export const INBOX_WHEN = `${ROWS_WHEN} E works on a focused row only.`;
/** These are no single characters, and stay when those are off. */
export const PLAYER_ARROWS: readonly Shortcut[] = [["Left and Right", "Five seconds back or forward"]];

/** Opens the page's shortcuts, with the switch that turns the single keys off (WCAG 2.1.4). */
export function ShortcutsButton({
  shortcuts,
  always = [],
  when = PLAYER_WHEN,
}: {
  shortcuts: readonly Shortcut[];
  always?: readonly Shortcut[];
  /** Where the focus has to be for them. */
  when?: string;
}) {
  const [isOpen, setIsOpen] = React.useState(false);
  const [isOn, setIsOn] = useSingleKeys();
  const id = React.useId();
  return (
    <>
      <IconButton
        label="Keyboard shortcuts"
        aria-haspopup="dialog"
        icon={<KeyboardIcon strokeWidth={ICON_STROKE} />}
        onClick={() => setIsOpen(true)}
      />
      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <DialogContent flat title="Keyboard shortcuts" description={when}>
          <div className="flex flex-col gap-4 text-body-sm">
            <label htmlFor={id} className="flex min-h-control-flat items-center gap-3 text-fg-primary pointer-coarse:min-h-11">
              <Checkbox id={id} checked={isOn} onCheckedChange={(next) => setIsOn(next === true)} />
              Use single-key shortcuts in this browser
            </label>
            <dl className="divide-y divide-subtle">
              {[...(isOn ? shortcuts : []), ...always].map(([keys, does]) => (
                <div key={keys} className="flex items-center justify-between gap-4 py-2">
                  <dt className="text-fg-secondary">{does}</dt>
                  <dd className="font-mono text-mono text-fg-primary">{keys}</dd>
                </div>
              ))}
            </dl>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
