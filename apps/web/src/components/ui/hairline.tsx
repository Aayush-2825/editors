import { cn } from "@/lib/cn";

export interface HairlineProps {
  orientation?: "horizontal" | "vertical";
  /** It separates content, and is read out as a separator. Otherwise it is decoration. */
  separates?: boolean;
  className?: string;
}

/** A 1px line in `--border-subtle`. Where space is enough, use space. */
export function Hairline({ orientation = "horizontal", separates = false, className }: HairlineProps) {
  return (
    <div
      role={separates ? "separator" : undefined}
      aria-orientation={separates ? orientation : undefined}
      aria-hidden={separates ? undefined : true}
      className={cn("shrink-0 bg-subtle", orientation === "vertical" ? "w-px self-stretch" : "h-px w-full", className)}
    />
  );
}
