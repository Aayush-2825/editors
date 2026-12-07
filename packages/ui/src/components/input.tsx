import * as React from "react";
import { cn } from "../lib/utils";

export function Input({
  className,
  type,
  ...props
}: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "flex h-11 w-full min-w-0 rounded-lg border border-input bg-secondary px-3.5 py-2 text-sm text-foreground caret-studio-red transition-[border-color,box-shadow] duration-150 ease-[var(--ease-studio-out)] outline-none hover:border-[#3A3A3A] placeholder:text-tertiary-foreground selection:bg-studio-red/30 selection:text-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-[#1F1F1F] disabled:text-tertiary-foreground file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 aria-invalid:border-studio-red aria-invalid:ring-2 aria-invalid:ring-studio-red/20",
        className,
      )}
      {...props}
    />
  );
}
