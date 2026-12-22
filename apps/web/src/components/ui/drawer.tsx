"use client";

import * as React from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { XIcon } from "lucide-react";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { IconButton } from "./icon-button";

export const Drawer = DialogPrimitive.Root;
export const DrawerTrigger = DialogPrimitive.Trigger;
export const DrawerClose = DialogPrimitive.Close;

export interface DrawerContentProps {
  title: string;
  description?: string;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

/** A modal panel at the right edge: focus stays inside until it closes. */
export function DrawerContent({ title, description, footer, children }: DrawerContentProps) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-scrim" />
      <DialogPrimitive.Content
        // Without a description Radix warns, unless it is told that there is none.
        {...(description ? {} : { "aria-describedby": undefined })}
        // Focus starts on the drawer, not on Close: focus there opens a tooltip, and
        // the first Escape would then close the tooltip instead of the drawer.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
        className="fixed inset-y-0 right-0 z-50 flex w-full max-w-105 flex-col border-l border-control bg-surface -outline-offset-2"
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
