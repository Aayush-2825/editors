"use client";

import * as React from "react";
import { cn } from "@/lib/cn";

export interface InlineTextProps {
  /** The name of the field: read out, not shown. */
  label: string;
  value: string;
  /**
   * Called with trimmed text that is new and not empty. While the promise is open
   * the new text stays and cannot be edited; afterwards `value` shows again, so a
   * refusal puts the old text back. A rejection ends here without a word: the caller
   * says what went wrong, with a toast, before it rejects or instead of it.
   */
  onCommit: (value: string) => void | Promise<unknown>;
  maxLength?: number;
  className?: string;
}

/** Text that can be edited in place, with an underline that is always there. Enter or leaving saves, Escape takes back. */
export function InlineText({ label, value, onCommit, maxLength, className }: InlineTextProps) {
  /** Null: not edited, so `value` shows. */
  const [draft, setDraft] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);

  const commit = async () => {
    if (saving || draft === null) return;
    const next = draft.trim();
    if (next === "" || next === value) {
      setDraft(null);
      return;
    }
    setDraft(next);
    setSaving(true);
    try {
      await onCommit(next);
    } catch {
      // Explained by the caller; see `onCommit`.
    } finally {
      setDraft(null);
      setSaving(false);
    }
  };

  return (
    <input
      type="text"
      aria-label={label}
      value={draft ?? value}
      maxLength={maxLength}
      readOnly={saving}
      aria-busy={saving || undefined}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => void commit()}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          void commit();
        } else if (event.key === "Escape" && draft !== null && !saving) {
          // Not for the panel around it, which would close.
          event.preventDefault();
          setDraft(null);
        }
      }}
      className={cn(
        "min-h-control-flat w-full min-w-0 border-b border-control text-base text-fg-primary sm:text-body-sm",
        "hover:border-fg-secondary focus:border-fg-strong pointer-coarse:min-h-11",
        className,
      )}
    />
  );
}
