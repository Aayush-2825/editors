import * as React from "react";
import { cn } from "@/lib/cn";

/**
 * Text input on tokens: `tile` radius, `--border-control` boundary, density
 * height with a 44px hit area on touch. 16px text below `sm` stops iOS zoom.
 */
export const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<"input">>(
  function Input({ className, type = "text", ...props }, ref) {
    return (
      <input
        {...props}
        ref={ref}
        type={type}
        className={cn(
          "h-control w-full min-w-0 rounded-tile border border-control bg-raised px-3 text-base text-fg-primary sm:text-sm",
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
