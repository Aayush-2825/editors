import * as React from "react";
import { cn } from "@/lib/cn";

export interface InputProps extends React.ComponentProps<"input"> {
  /** The flat look of DESIGN_SYSTEM section 12. New and moved screens set it. */
  flat?: boolean;
}

/**
 * Text input on tokens: `--border-control` boundary, density height with a 44px
 * hit area on touch; `tile` radius, or 2px when flat. 16px text below `sm` stops
 * iOS zoom.
 */
export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  function Input({ className, type = "text", flat = false, ...props }, ref) {
    return (
      <input
        {...props}
        ref={ref}
        type={type}
        className={cn(
          "w-full min-w-0 border border-control text-base text-fg-primary",
          flat
            ? "h-control-flat rounded-control bg-inset px-2 sm:text-body-sm"
            : "h-control rounded-tile bg-raised px-3 sm:text-sm",
          "placeholder:text-fg-muted pointer-coarse:min-h-11",
          "read-only:bg-inset read-only:text-fg-secondary",
          "disabled:cursor-not-allowed disabled:text-fg-disabled",
          "aria-invalid:border-status-urgent",
          className,
        )}
      />
    );
  },
);
