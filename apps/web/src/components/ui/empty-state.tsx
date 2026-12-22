import * as React from "react";
import { cn } from "@/lib/cn";

export interface EmptyStateProps {
  icon: React.ReactNode;
  /** One line. */
  message: string;
  /** At most one action. */
  action?: React.ReactNode;
  className?: string;
  /** No box, as DESIGN_SYSTEM section 12 asks. New and moved screens set it. */
  flat?: boolean;
}

export function EmptyState({ icon, message, action, className, flat = false }: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-3 text-center",
        flat ? "py-8" : "rounded-well border border-dashed border-subtle bg-inset px-6 py-8",
        className,
      )}
    >
      <span aria-hidden="true" className={cn("text-fg-muted", flat ? "[&>svg]:size-4" : "[&>svg]:size-6")}>
        {icon}
      </span>
      <p className={cn("text-fg-secondary", flat ? "text-body-sm" : "text-body")}>{message}</p>
      {action}
    </div>
  );
}
