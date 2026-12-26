"use client";

import * as React from "react";
import { Tabs as TabsPrimitive } from "radix-ui";
import { cn } from "@/lib/cn";

/** Words with a 2px line under the active one: the `Normal` and `Canvas` strip of a project. */
export const UnderlineTabs = TabsPrimitive.Root;
export const UnderlineTabsContent = TabsPrimitive.Content;

export interface UnderlineTabsListProps
  extends Omit<React.ComponentProps<typeof TabsPrimitive.List>, "aria-label"> {
  "aria-label": string;
}

export function UnderlineTabsList({ className, ...props }: UnderlineTabsListProps) {
  return <TabsPrimitive.List className={cn("flex gap-4 border-b border-subtle", className)} {...props} />;
}

export function UnderlineTabsTrigger({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      className={cn(
        "-mb-px inline-flex min-h-row-flat items-center border-b-2 border-transparent text-body-sm font-semibold",
        "text-fg-secondary transition-colors duration-120 ease-out hover:text-fg-strong",
        "data-[state=active]:border-accent-text data-[state=active]:text-fg-strong pointer-coarse:min-h-11",
        className,
      )}
      {...props}
    />
  );
}
