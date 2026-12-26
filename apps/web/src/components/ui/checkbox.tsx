"use client";

import * as React from "react";
import { CheckIcon, MinusIcon } from "lucide-react";
import { Checkbox as CheckboxPrimitive } from "radix-ui";
import { cn } from "@/lib/cn";

/**
 * Checked is the accent fill with a tick, and mixed the same with a line, so the state
 * never rests on colour.
 * The invisible `after` layer widens the hit area to 24px, and to 44 on touch. It starts inside the edge.
 */
export function Checkbox({ className, ...props }: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      className={cn(
        "relative size-4 shrink-0 rounded-sm border border-control bg-raised",
        "data-[state=checked]:border-accent-bg data-[state=checked]:bg-accent-bg data-[state=checked]:text-accent-fg",
        "data-[state=indeterminate]:border-accent-bg data-[state=indeterminate]:bg-accent-bg data-[state=indeterminate]:text-accent-fg",
        "disabled:cursor-not-allowed disabled:opacity-60",
        "after:absolute after:-inset-1.25 pointer-coarse:after:-inset-3.75",
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator className="flex items-center justify-center">
        {props.checked === "indeterminate" ? (
          <MinusIcon aria-hidden="true" className="size-3" />
        ) : (
          <CheckIcon aria-hidden="true" className="size-3" />
        )}
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}
