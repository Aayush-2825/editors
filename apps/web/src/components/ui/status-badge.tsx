import { cn } from "@/lib/cn";
import { STATUS_DOT, STATUS_SOLID, STATUS_TINT, type StatusName } from "./status";

export interface StatusBadgeProps {
  status: StatusName;
  label: string;
  /** Solid fill is for the single hero status on a page only. */
  solid?: boolean;
  className?: string;
}

/** Dot plus text label, tinted by default. Colour is never the only signal. */
export function StatusBadge({ status, label, solid = false, className }: StatusBadgeProps) {
  return (
    <span
      data-status={status}
      className={cn(
        "inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-caption whitespace-nowrap",
        solid ? STATUS_SOLID[status] : STATUS_TINT[status],
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          solid ? "bg-current" : STATUS_DOT[status],
        )}
      />
      {label}
    </span>
  );
}
