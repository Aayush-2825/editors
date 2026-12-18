import * as React from "react";
import { cn } from "@/lib/cn";

export interface EmptyStateProps {
  icon: React.ReactNode;
  /** One line. */
  message: string;
  /** At most one action. */
  action?: React.ReactNode;
  className?: string;
}

export function EmptyState({ icon, message, action, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-3 rounded-well border border-dashed border-subtle bg-inset px-6 py-8 text-center",
        className,
      )}
    >
      <span aria-hidden="true" className="text-fg-muted [&>svg]:size-6">
        {icon}
      </span>
      <p className="text-body text-fg-secondary">{message}</p>
      {action}
    </div>
  );
}
