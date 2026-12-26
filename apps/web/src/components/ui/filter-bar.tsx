import * as React from "react";
import { cn } from "@/lib/cn";

/**
 * The row of controls above a list: search, filters, a view toggle. Every flat control
 * in it is 36px high (44px on touch), whatever the density around it. A filter here is an
 * `InlineSelect field`, so that it has the edge of the search field beside it.
 */
export function FilterBar({ className, ...props }: React.ComponentProps<"div">) {
  return <div {...props} className={cn("filter-bar flex min-w-0 flex-wrap items-center gap-2", className)} />;
}
