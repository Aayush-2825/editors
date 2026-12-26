"use client";

import * as React from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { XIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { useReturnFocus } from "@/lib/use-return-focus";
import { IconButton } from "./icon-button";

export const Drawer = DialogPrimitive.Root;
export const DrawerTrigger = DialogPrimitive.Trigger;
export const DrawerClose = DialogPrimitive.Close;

export interface DrawerContentProps {
  title: string;
  description?: string;
  footer?: React.ReactNode;
  side?: "left" | "right";
  children: React.ReactNode;
}

/** A modal panel at an edge of the screen: focus stays inside until it closes. */
export function DrawerContent({ title, description, footer, side = "right", children }: DrawerContentProps) {
  const { remember, giveBack } = useReturnFocus();
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-scrim" />
      <DialogPrimitive.Content
        // Without a description Radix warns, unless it is told that there is none.
        {...(description ? {} : { "aria-describedby": undefined })}
        // Focus starts on the drawer, not on Close: focus there opens a tooltip, and
        // the first Escape would then close the tooltip instead of the drawer.
        onOpenAutoFocus={(event) => {
          remember();
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
        onCloseAutoFocus={giveBack}
        className={cn(
          "fixed inset-y-0 z-50 flex w-full flex-col border-control layer-drawer -outline-offset-2",
          side === "left" ? "left-0 max-w-80 border-r" : "right-0 max-w-105 border-l",
        )}
      >
        <div className="flex min-h-topbar shrink-0 items-center justify-between gap-4 px-4 py-2">
          <div className="min-w-0">
            <DialogPrimitive.Title className="truncate text-section text-fg-strong">{title}</DialogPrimitive.Title>
            {description ? (
              <DialogPrimitive.Description className="text-body-sm text-fg-secondary">
                {description}
              </DialogPrimitive.Description>
            ) : null}
          </div>
          <DialogPrimitive.Close asChild>
            <IconButton label="Close" icon={<XIcon strokeWidth={ICON_STROKE} />} />
          </DialogPrimitive.Close>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">{children}</div>
        {footer ? (
          <div className="flex flex-wrap justify-end gap-2 border-t border-subtle px-4 py-3">{footer}</div>
        ) : null}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}
