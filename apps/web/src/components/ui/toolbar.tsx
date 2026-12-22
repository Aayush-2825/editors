"use client";

import * as React from "react";
import { Toolbar as ToolbarPrimitive } from "radix-ui";
import { cn } from "@/lib/cn";

export interface ToolbarProps extends Omit<React.ComponentProps<typeof ToolbarPrimitive.Root>, "aria-label"> {
  "aria-label": string;
}

/** A row of controls with one tab stop; arrows, Home and End move inside it. */
export function Toolbar({ className, ...props }: ToolbarProps) {
  return <ToolbarPrimitive.Root className={cn("flex flex-wrap items-center gap-2", className)} {...props} />;
}

/** Wraps one Button, IconButton or menu trigger. */
export function ToolbarItem({ children }: { children: React.ReactElement }) {
  return <ToolbarPrimitive.Button asChild>{children}</ToolbarPrimitive.Button>;
}

export function ToolbarSeparator() {
  return <ToolbarPrimitive.Separator className="h-4 w-px bg-subtle" />;
}
