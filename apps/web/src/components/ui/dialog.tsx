"use client";

import * as React from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { XIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { useReturnFocus } from "@/lib/use-return-focus";
import { IconButton } from "./icon-button";

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

export interface DialogContentProps
  extends Omit<React.ComponentProps<typeof DialogPrimitive.Content>, "title"> {
  title: string;
  description?: string;
  footer?: React.ReactNode;
  /** The flat look of DESIGN_SYSTEM section 12. New and moved screens set it. */
  flat?: boolean;
}

export function DialogContent({
  title,
  description,
  footer,
  flat = false,
  className,
  children,
  onOpenAutoFocus,
  onCloseAutoFocus,
  ...props
}: DialogContentProps) {
  const { remember, giveBack } = useReturnFocus();
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-scrim" />
      <DialogPrimitive.Content
        // Without a description Radix warns, unless it is told that there is none.
        {...(description ? {} : { "aria-describedby": undefined })}
        // Not on Close, where Radix would start: focus there opens a tooltip, and the
        // first Escape would then close the tooltip instead of the dialog.
        onOpenAutoFocus={(event) => {
          remember();
          if (onOpenAutoFocus || !flat) return onOpenAutoFocus?.(event);
          event.preventDefault();
          const dialog = event.currentTarget as HTMLElement;
          (dialog.querySelector<HTMLElement>("input, select, textarea") ?? dialog).focus();
        }}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event);
          giveBack(event);
        }}
        className={cn(
          "fixed top-1/2 left-1/2 z-50 flex max-h-dvh w-11/12 max-w-lg -translate-x-1/2 -translate-y-1/2",
          "layer-floating flex-col gap-4",
          flat ? "rounded-control border border-control p-4" : "rounded-bento p-6 shadow-(--shadow-pop)",
          className,
        )}
        {...props}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <DialogPrimitive.Title className={cn("text-fg-strong", flat ? "text-h3" : "text-h2")}>{title}</DialogPrimitive.Title>
            {description ? (
              <DialogPrimitive.Description className="mt-1 text-body-sm text-fg-secondary">
                {description}
              </DialogPrimitive.Description>
            ) : null}
          </div>
          {flat ? (
            <DialogPrimitive.Close asChild>
              <IconButton label="Close" icon={<XIcon strokeWidth={ICON_STROKE} />} />
            </DialogPrimitive.Close>
          ) : (
            <DialogPrimitive.Close
              aria-label="Close"
              className="inline-flex size-8 pointer-coarse:size-11 shrink-0 items-center justify-center rounded-full text-fg-secondary hover:bg-raised hover:text-fg-primary"
            >
              <XIcon aria-hidden="true" className="size-4" />
            </DialogPrimitive.Close>
          )}
        </div>
        <div className="min-h-0 overflow-y-auto">{children}</div>
        {footer ? <div className="flex flex-wrap justify-end gap-2">{footer}</div> : null}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}
