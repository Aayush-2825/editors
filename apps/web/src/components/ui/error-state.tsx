import { TriangleAlertIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { Button } from "./button";

export interface ErrorStateProps {
  /** Fixed copy, never a raw server message. */
  message: string;
  onRetry?: () => void;
  requestId?: string;
  className?: string;
  /** No box, as DESIGN_SYSTEM section 12 asks. New and moved screens set it. */
  flat?: boolean;
}

export function ErrorState({ message, onRetry, requestId, className, flat = false }: ErrorStateProps) {
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-col items-start gap-3",
        flat ? "py-4" : "rounded-well border border-status-urgent bg-surface p-4",
        className,
      )}
    >
      <p className="flex items-center gap-2 text-body text-fg-primary">
        <TriangleAlertIcon aria-hidden="true" className="size-4 shrink-0 text-status-urgent-fg" />
        {message}
      </p>
      {requestId ? <p className="font-mono text-caption text-fg-muted">Request {requestId}</p> : null}
      {onRetry ? (
        <Button flat={flat} size="sm" onClick={onRetry}>
          Try again
        </Button>
      ) : null}
    </div>
  );
}
