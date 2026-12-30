"use client";

import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/cn";
import { Spinner } from "./spinner";
import { Tooltip } from "./tooltip";

export const buttonVariants = cva(
  [
    "group/ic relative inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-full",
    "text-body-sm font-semibold transition-colors duration-120 ease-out select-none",
    "pointer-coarse:min-h-11 pointer-coarse:min-w-11",
    "aria-disabled:cursor-not-allowed aria-disabled:opacity-60",
  ],
  {
    variants: {
      variant: {
        primary: "bg-accent-bg text-accent-fg hover:bg-accent-bg-hover",
        secondary:
          "border border-frame bg-raised text-fg-primary hover:border-fg-secondary hover:bg-selected",
        ghost: "text-fg-secondary hover:bg-raised hover:text-fg-primary",
        destructive:
          "border border-status-urgent bg-transparent text-status-urgent-fg hover:bg-status-urgent-tint",
      },
      size: {
        sm: "h-8 px-3",
        md: "h-control px-4",
        icon: "size-control",
      },
    },
    defaultVariants: { variant: "secondary", size: "md" },
  },
);

/**
 * DESIGN_SYSTEM section 12: 2px corners, 28 or 36px high by density, 44px on touch.
 * A separate set, not overrides, so that nothing of the older look can leak in.
 */
export const flatButtonVariants = cva(
  [
    "group/ic relative inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-control",
    "text-body-sm font-semibold transition-colors duration-120 ease-out select-none",
    "pointer-coarse:min-h-11 pointer-coarse:min-w-11",
    "aria-disabled:cursor-not-allowed aria-disabled:opacity-60",
  ],
  {
    variants: {
      variant: {
        primary: "bg-accent-bg text-accent-fg hover:bg-accent-bg-hover",
        secondary: "border border-frame bg-raised text-fg-primary hover:border-fg-secondary hover:bg-selected hover:text-fg-strong",
        ghost: "text-fg-secondary hover:bg-raised hover:text-fg-strong",
        destructive: "border border-status-urgent text-status-urgent-fg hover:bg-status-urgent-tint",
      },
      size: {
        sm: "px-2",
        md: "px-3",
        icon: "size-control-flat",
      },
    },
    // Heights stand here, so that the primary's is not fought over by two classes.
    compoundVariants: [
      { variant: ["secondary", "ghost", "destructive"], size: ["sm", "md"], className: "h-control-flat" },
      { variant: "primary", size: ["sm", "md"], className: "h-control-cta max-md:min-h-11" },
    ],
    defaultVariants: { variant: "secondary", size: "md" },
  },
);

export type ButtonVariant = NonNullable<VariantProps<typeof buttonVariants>["variant"]>;
export type ButtonSize = NonNullable<VariantProps<typeof buttonVariants>["size"]>;

export interface ButtonProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "disabled"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** The flat look of DESIGN_SYSTEM section 12. New and moved screens set it. */
  flat?: boolean;
  /** Keeps the width and swaps the content for a spinner; the button stays inert. */
  loading?: boolean;
  /**
   * Why the action is unavailable right now. Renders `aria-disabled` (still
   * focusable) with a tooltip carrying the reason, per DESIGN_SYSTEM 5 and 7.
   * Pass a string from the fixed copy map, never a raw server message.
   */
  disabledReason?: string;
  /** Inert without a reason, for example while a form is incomplete. */
  inert?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "secondary",
    size = "md",
    flat = false,
    loading = false,
    disabledReason,
    inert = false,
    className,
    onClick,
    children,
    type = "button",
    ...rest
  },
  ref,
) {
  const blocked = loading || inert || Boolean(disabledReason);
  const button = (
    <button
      {...rest}
      ref={ref}
      type={type}
      aria-disabled={blocked || undefined}
      aria-busy={loading || undefined}
      className={cn((flat ? flatButtonVariants : buttonVariants)({ variant, size }), className)}
      onClick={(event) => {
        if (blocked) {
          event.preventDefault();
          return;
        }
        onClick?.(event);
      }}
    >
      <span className={cn("inline-flex items-center gap-2", loading && "invisible")}>
        {children}
      </span>
      {loading ? (
        <span className="absolute inset-0 flex items-center justify-center">
          <Spinner />
          <span className="sr-only">Loading</span>
        </span>
      ) : null}
    </button>
  );
  if (disabledReason) {
    return <Tooltip content={disabledReason}>{button}</Tooltip>;
  }
  return button;
});
