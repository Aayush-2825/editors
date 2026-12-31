"use client";

import * as React from "react";
import { Tabs as TabsPrimitive } from "radix-ui";
import { cn } from "@/lib/cn";
import { TAB_CHOSEN_BY_STATE, TAB_LOOK, TAB_STRIP } from "./tab-look";

/** A tab list in the shared tab look (`tab-look`). */
export const UnderlineTabs = TabsPrimitive.Root;
export const UnderlineTabsContent = TabsPrimitive.Content;

export interface UnderlineTabsListProps
  extends Omit<React.ComponentProps<typeof TabsPrimitive.List>, "aria-label"> {
  "aria-label": string;
}

export function UnderlineTabsList({ className, ...props }: UnderlineTabsListProps) {
  return <TabsPrimitive.List className={cn(TAB_STRIP, className)} {...props} />;
}

export function UnderlineTabsTrigger({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      className={cn(TAB_LOOK, TAB_CHOSEN_BY_STATE, className)}
      {...props}
    />
  );
}
