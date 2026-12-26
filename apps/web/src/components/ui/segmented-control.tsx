"use client";

import * as React from "react";
import { cn } from "@/lib/cn";

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: React.ReactNode;
}

export interface SegmentedControlProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  "aria-label": string;
  className?: string;
}

/** Radio group semantics with arrow-key movement. One edge around all, the chosen one with a fill and a 2px line under it. */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  className,
  ...rest
}: SegmentedControlProps<T>) {
  const refs = React.useRef<(HTMLButtonElement | null)[]>([]);

  const move = (from: number, delta: number) => {
    const next = (from + delta + options.length) % options.length;
    const option = options[next];
    if (!option) return;
    onChange(option.value);
    refs.current[next]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label={rest["aria-label"]}
      // Each part has its edge and lies over the one before it by that edge, also where they wrap.
      className={cn("inline-flex pt-px pl-px", className)}
    >
      {options.map((option, index) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            ref={(node) => {
              refs.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowRight" || event.key === "ArrowDown") {
                event.preventDefault();
                move(index, 1);
              } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
                event.preventDefault();
                move(index, -1);
              }
            }}
            className={cn(
              "relative -mt-px -ml-px inline-flex h-control-flat items-center gap-2 border border-control px-3 text-body-sm font-semibold whitespace-nowrap",
              "rounded-control focus-visible:z-10",
              "transition-colors duration-120 pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:justify-center",
              selected
                ? "bg-selected text-fg-strong after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-accent-text"
                : "bg-inset text-fg-secondary hover:bg-selected hover:text-fg-strong",
            )}
          >
            {option.icon}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
