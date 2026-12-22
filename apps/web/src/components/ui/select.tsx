import * as React from "react";
import { ChevronDownIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { ICON_STROKE } from "@/lib/icon-stroke";

/** The browser's own select as a form field, flat. In a row or a picture's text use `InlineSelect`. */
export const Select = React.forwardRef<HTMLSelectElement, React.ComponentProps<"select">>(function Select(
  { className, children, ...props },
  ref,
) {
  return (
    <span className={cn("relative block w-full min-w-0", className)}>
      <select
        {...props}
        ref={ref}
        className={cn(
          "h-control-flat w-full min-w-0 appearance-none truncate rounded-control border border-control bg-inset pr-8 pl-2",
          "text-base text-fg-primary sm:text-body-sm pointer-coarse:min-h-11",
          "disabled:cursor-not-allowed disabled:text-fg-disabled aria-invalid:border-status-urgent",
        )}
      >
        {children}
      </select>
      <ChevronDownIcon
        aria-hidden="true"
        strokeWidth={ICON_STROKE}
        className="pointer-events-none absolute inset-y-0 right-2 my-auto size-3.5 text-fg-secondary"
      />
    </span>
  );
});
