"use client";

import * as React from "react";
import { ChevronDownIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { Button } from "./button";

export interface InlineSelectProps<T extends string> {
  /** The name of the field: read out, not shown. */
  label: string;
  value: T | null;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  /** Shown for null, and for a value that is no longer among the options. */
  placeholder?: string;
  /** From the fixed copy map. Someone who may never change it gets plain text instead of this. */
  disabledReason?: string;
}

/** A choice that reads as text, with a caret that is always there. The list is the browser's own. */
export function InlineSelect<T extends string>({
  label,
  value,
  options,
  onChange,
  placeholder = "Not set",
  disabledReason,
}: InlineSelectProps<T>) {
  const chosen = options.find((option) => option.value === value);
  const caret = "size-3.5 shrink-0 text-fg-secondary";
  if (disabledReason) {
    const text = chosen?.label ?? placeholder;
    return (
      <Button flat variant="ghost" size="sm" disabledReason={disabledReason} aria-label={`${label}: ${text}`}>
        {text}
        <ChevronDownIcon aria-hidden="true" strokeWidth={ICON_STROKE} className={caret} />
      </Button>
    );
  }
  return (
    <span className="relative inline-flex max-w-full min-w-11 items-center">
      <select
        aria-label={label}
        value={chosen ? chosen.value : ""}
        onChange={(event) => onChange(event.target.value as T)}
        className={cn(
          "field-sizing-content min-h-control-flat max-w-full min-w-full cursor-pointer appearance-none truncate rounded-control pr-5 pl-1",
          "text-base text-fg-primary hover:bg-raised hover:text-fg-strong sm:text-body-sm pointer-coarse:min-h-11",
        )}
      >
        {/* Without it the browser would show the first option as if it were chosen. */}
        {chosen ? null : (
          <option value="" disabled hidden>
            {placeholder}
          </option>
        )}
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDownIcon
        aria-hidden="true"
        strokeWidth={ICON_STROKE}
        className={cn(caret, "pointer-events-none absolute right-1")}
      />
    </span>
  );
}
