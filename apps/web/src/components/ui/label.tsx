import * as React from "react";
import { cn } from "@/lib/cn";

/** A field label; always pair it with a control through `htmlFor`. */
export function Label({ className, ...props }: React.ComponentProps<"label">) {
  return <label className={cn("text-body-sm font-semibold text-fg-primary", className)} {...props} />;
}
