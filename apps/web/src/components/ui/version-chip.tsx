import { cn } from "@/lib/cn";

export interface VersionChipProps {
  /** Display number: renders as `v2`. Identity is the text UUID, never this number. */
  number: number;
  latest?: boolean;
  /** An older version: shows the note, and callers disable Approve on it. */
  superseded?: boolean;
  className?: string;
}

export function VersionChip({ number, latest = false, superseded = false, className }: VersionChipProps) {
  return (
    <span
      className={cn(
        "inline-flex h-6 items-center gap-1.5 rounded-control border border-control bg-canvas px-1.5",
        "font-mono text-mono text-fg-primary",
        className,
      )}
    >
      v{number}
      {latest ? <span className="font-sans text-caption text-fg-secondary">Latest</span> : null}
      {superseded ? (
        <span className="font-sans text-caption text-status-attention-fg">Superseded</span>
      ) : null}
    </span>
  );
}
