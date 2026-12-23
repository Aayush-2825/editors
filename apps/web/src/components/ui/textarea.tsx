import * as React from "react";
import { cn } from "@/lib/cn";

/** Text of several lines, flat: the edge of `Input flat`. */
export const Textarea = React.forwardRef<HTMLTextAreaElement, React.ComponentProps<"textarea">>(function Textarea(
  { className, rows = 3, ...props },
  ref,
) {
  return (
    <textarea
      {...props}
      ref={ref}
      rows={rows}
      className={cn(
        "w-full min-w-0 rounded-control border border-control bg-inset p-2 text-base text-fg-primary sm:text-body-sm",
        "placeholder:text-fg-muted read-only:text-fg-secondary aria-invalid:border-status-urgent",
        className,
      )}
    />
  );
});
