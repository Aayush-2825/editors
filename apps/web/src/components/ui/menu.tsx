"use client";

import * as React from "react";
import { DropdownMenu as MenuPrimitive } from "radix-ui";
import { cn } from "@/lib/cn";

/**
 * The flat menu. The shell's `DropdownMenu` keeps the older look until the shell
 * moves; both are the same Radix menu underneath.
 */
export const Menu = MenuPrimitive.Root;
export const MenuTrigger = MenuPrimitive.Trigger;

export function MenuContent({
  className,
  sideOffset = 4,
  ...props
}: React.ComponentProps<typeof MenuPrimitive.Content>) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Content
        sideOffset={sideOffset}
        className={cn(
          "z-50 min-w-48 rounded-control border border-control layer-floating py-1 text-body-sm text-fg-primary",
          className,
        )}
        {...props}
      />
    </MenuPrimitive.Portal>
  );
}

export interface MenuItemProps extends React.ComponentProps<typeof MenuPrimitive.Item> {
  destructive?: boolean;
}

/** The focus ring stays, drawn inside the row: a fill alone is about 1.2:1 against the menu. */
export function MenuItem({ destructive = false, className, ...props }: MenuItemProps) {
  return (
    <MenuPrimitive.Item
      className={cn(
        "flex min-h-8 cursor-pointer items-center gap-2 px-3 -outline-offset-2 pointer-coarse:min-h-11",
        "data-highlighted:bg-raised data-disabled:cursor-not-allowed data-disabled:text-fg-disabled",
        destructive ? "text-status-urgent-fg" : "data-highlighted:text-fg-strong",
        className,
      )}
      {...props}
    />
  );
}

export function MenuLabel({ className, ...props }: React.ComponentProps<typeof MenuPrimitive.Label>) {
  return <MenuPrimitive.Label className={cn("px-3 py-1 text-caption text-fg-muted", className)} {...props} />;
}

export function MenuSeparator({ className, ...props }: React.ComponentProps<typeof MenuPrimitive.Separator>) {
  return <MenuPrimitive.Separator className={cn("my-1 h-px bg-subtle", className)} {...props} />;
}
