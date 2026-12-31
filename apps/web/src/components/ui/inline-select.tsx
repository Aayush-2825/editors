"use client";

import * as React from "react";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { Select as SelectPrimitive } from "radix-ui";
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
  /** On the control itself, for a height that its neighbours set. */
  className?: string;
}

/** Radix keeps the empty string for "nothing chosen", and some lists have a row whose value it is. */
const EMPTY = "__empty__";
const toRow = (value: string) => value || EMPTY;
const fromRow = (value: string) => (value === EMPTY ? "" : value);

/**
 * A choice that reads as text, with a caret that is always there. Its list is the app's own,
 * flat on the floating tone, with the keys of a listbox: arrows, Home, End, typing, Enter, Escape.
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
  className,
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
    <SelectPrimitive.Root value={chosen ? toRow(chosen.value) : ""} onValueChange={(next) => onChange(fromRow(next) as T)}>
      <SelectPrimitive.Trigger
        aria-label={label}
        data-value={chosen?.value ?? ""}
        className={cn(
          "inline-flex max-w-full min-w-12 cursor-pointer items-center rounded-control border text-left",
          field
            ? "h-control-flat border-control bg-inset px-2 max-sm:grow hover:border-fg-secondary max-md:min-h-11 pointer-coarse:min-h-11"
            : "min-h-control-flat border-transparent px-1 hover:border-control hover:bg-raised aria-expanded:border-control pointer-coarse:min-h-11",
          className,
        )}
      >
        <span data-inline-value="" className={cn("inline-flex min-w-0 items-center text-body-sm", field ? "flex-1 justify-between gap-2" : "gap-1", tone)}>
          {content}
        </span>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          sideOffset={4}
          className="z-50 max-h-(--radix-select-content-available-height) min-w-(--radix-select-trigger-width) max-w-72 overflow-hidden rounded-control border border-subtle layer-floating text-body-sm text-fg-primary"
        >
          <SelectPrimitive.Viewport className="py-1">
            {options.map((option) => (
              <SelectPrimitive.Item
                key={option.value}
                value={toRow(option.value)}
                data-value={option.value}
                disabled={option.blocked !== undefined}
                className={cn(
                  "flex min-h-control-flat cursor-pointer items-center gap-2 px-3 -outline-offset-2 select-none max-md:min-h-11 pointer-coarse:min-h-11",
                  "data-[highlighted]:bg-selected data-[highlighted]:text-fg-strong data-[disabled]:cursor-not-allowed data-[disabled]:text-fg-disabled",
                )}
              >
                {option.status ? <StatusMark status={option.status} /> : null}
                <SelectPrimitive.ItemText>
                  {option.blocked === undefined ? option.label : `${option.label} (${option.blocked})`}
                </SelectPrimitive.ItemText>
                <SelectPrimitive.ItemIndicator className="ml-auto">
                  <CheckIcon aria-hidden="true" strokeWidth={ICON_STROKE} className="size-4" />
                </SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
