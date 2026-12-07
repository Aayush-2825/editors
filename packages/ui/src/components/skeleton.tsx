import * as React from "react";
import { cn } from "../lib/utils";

export function Skeleton({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-slot="skeleton"
      className={cn("bg-accent/70 animate-pulse rounded-md", className)}
      {...props}
    />
  );
}
