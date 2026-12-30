"use client";

import * as React from "react";
import { Button, type ButtonProps } from "./button";
import { Tooltip } from "./tooltip";

export interface IconButtonProps extends Omit<ButtonProps, "children" | "size" | "flat" | "aria-label"> {
  /** The name: read out, and shown in the tooltip. */
  label: string;
  /** A lucide icon with `strokeWidth={ICON_STROKE}`, or a `CodecIcon`, which keeps its 20px. */
  icon: React.ReactNode;
}

/** A 16px icon in a 28 or 36px button, 44px on touch. If the word is short, use a Button with the word. */
export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, icon, variant = "ghost", disabledReason, ...rest },
  ref,
) {
  const button = (
    <Button {...rest} ref={ref} flat size="icon" variant={variant} disabledReason={disabledReason} aria-label={label}>
      <span aria-hidden="true" className="[&>.lucide]:size-4">
        {icon}
      </span>
    </Button>
  );
  // A blocked button already has a tooltip: the reason.
  return disabledReason ? button : <Tooltip content={label}>{button}</Tooltip>;
});
