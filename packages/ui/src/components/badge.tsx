import * as React from "react";
import { Slot } from "radix-ui";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../lib/utils";

const badgeVariants = cva(
  "inline-flex items-center justify-center rounded-sm border px-2 py-0.5 text-xs font-medium w-fit whitespace-nowrap shrink-0 [&>svg]:size-3 gap-1.5 [&>svg]:pointer-events-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-2 transition-[color,background-color,border-color] duration-150 overflow-hidden",
  {
    variants: {
      variant: {
        default:
          "border-transparent bg-primary text-primary-foreground",
        brand:
          "border-studio-red/40 bg-studio-red/12 text-studio-red",
        secondary:
          "border-border bg-secondary text-secondary-foreground",
        outline:
          "border-border text-foreground bg-transparent",
        destructive:
          "border-studio-red/40 bg-studio-red/12 text-studio-red",
        success:
          "border-studio-success/40 bg-studio-success/12 text-studio-success",
        warning:
          "border-studio-warning/40 bg-studio-warning/12 text-studio-warning",
        info:
          "border-studio-info/40 bg-studio-info/12 text-studio-info",
        champagne:
          "border-border bg-secondary text-foreground",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {
  asChild?: boolean;
}

export function Badge({
  className,
  variant = "default",
  asChild = false,
  ...props
}: BadgeProps) {
  const Comp = asChild ? Slot.Root : "span";

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  );
}

export { badgeVariants };
