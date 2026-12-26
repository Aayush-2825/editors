"use client";

import * as React from "react";
import { ChevronDownIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { Button } from "./button";
import { Initial } from "./initial";
import { STATUS_TEXT, type StatusName } from "./status";
import { StatusMark } from "./status-label";

export interface InlineSelectOption<T extends string> {
  value: T;
  label: string;
  /** Its icon stands before the word, in its colour. */
  status?: StatusName;
  /** Why it cannot be chosen now. It stays in the list, grey, with this after its name. */
  blocked?: string;
}

export interface InlineSelectProps<T extends string> {
  /** The name of the field: read out, not shown. */
  label: string;
  value: T | null;
  options: readonly InlineSelectOption<T>[];
  onChange: (value: T) => void;
  /** Shown for null, and for a value that is no longer among the options. */
  placeholder?: string;
  /** The options are people: the initial stands before the name. */
  person?: boolean;
  /**
   * From the fixed copy map. Someone who may never change it gets a `StatusLabel`
   * or an `InlineLabel` instead of this.
   */
  disabledReason?: string;
  /** In a `FilterBar`: the fill, edge and height of the fields beside it. */
  field?: boolean;
}

/**
 * A choice that reads as text, with a caret that is always there. The list is the
 * browser's own: a transparent select covers what is shown, so that the text can
 * have an icon and be cut short, and the text of the field stays 16px, which keeps
 * iOS from zooming in.
 */
export function InlineSelect<T extends string>({
  label,
  value,
  options,
  onChange,
  placeholder = "Not set",
  person = false,
  disabledReason,
  field = false,
}: InlineSelectProps<T>) {
  const chosen = options.find((option) => option.value === value);
  const text = chosen?.label ?? placeholder;
  const content = (
    <>
      {chosen?.status ? <StatusMark status={chosen.status} /> : null}
      {person && chosen ? <Initial name={chosen.label} /> : null}
      <span className="truncate">{text}</span>
      <ChevronDownIcon aria-hidden="true" strokeWidth={ICON_STROKE} className="size-3.5 shrink-0 text-fg-secondary" />
    </>
  );
  const tone = chosen?.status ? STATUS_TEXT[chosen.status] : "text-fg-primary";
  if (disabledReason) {
    return (
      <Button
        flat
        variant="ghost"
        size="sm"
        disabledReason={disabledReason}
        aria-label={`${label}: ${text}`}
        className="px-1"
      >
        <span className={cn("inline-flex min-w-0 items-center gap-1 font-normal", tone)}>{content}</span>
      </Button>
    );
  }
  return (
    <span
      className={cn(
        "relative inline-flex max-w-full min-w-12 items-center rounded-control border",
        field
          ? "h-control-flat border-control bg-inset px-2 max-sm:grow hover:border-fg-secondary pointer-coarse:min-h-11"
          : // 48px on touch, because the select inside the edge has to keep 44.
            "min-h-control-flat border-transparent px-1 hover:border-control hover:bg-raised has-focus-visible:border-control pointer-coarse:min-h-12",
        "has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus",
      )}
    >
      <span
        data-inline-value=""
        aria-hidden="true"
        className={cn("inline-flex min-w-0 items-center text-body-sm", field ? "flex-1 justify-between gap-2" : "gap-1", tone)}
      >
        {content}
      </span>
      <select
        aria-label={label}
        value={chosen ? chosen.value : ""}
        onChange={(event) => onChange(event.target.value as T)}
        className={cn(
          "absolute cursor-pointer appearance-none text-base opacity-0",
          // Over its own edge as well, so that the whole height answers.
          field ? "cover-edge" : "inset-0 size-full",
        )}
      >
        {/* Without it the browser would take the first option as chosen. */}
        {chosen ? null : (
          <option value="" disabled hidden>
            {placeholder}
          </option>
        )}
        {options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.blocked !== undefined}>
            {option.blocked === undefined ? option.label : `${option.label} (${option.blocked})`}
          </option>
        ))}
      </select>
    </span>
  );
}
