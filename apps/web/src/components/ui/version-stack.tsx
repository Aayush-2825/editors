import { cn } from "@/lib/cn";
import { VersionChip } from "./version-chip";

export interface VersionStackProps {
  versions: ReadonlyArray<{ id: string; versionNumber: number }>;
  currentId?: string;
  /** Without it the stack is a read-only summary. */
  onSelect?: (id: string) => void;
  className?: string;
}

/** Versions newest first, in one line that scrolls; the latest is marked and the older ones say "Superseded". */
export function VersionStack({ versions, currentId, onSelect, className }: VersionStackProps) {
  const ordered = [...versions].sort((a, b) => b.versionNumber - a.versionNumber);
  return (
    <ul aria-label="Versions" className={cn("flex min-w-0 items-center gap-1.5 overflow-x-auto p-1", className)}>
      {ordered.map((version, index) => {
        const chip = (
          <VersionChip
            number={version.versionNumber}
            latest={index === 0}
            superseded={index > 0}
            className={version.id === currentId ? "bg-selected" : undefined}
          />
        );
        return (
          <li key={version.id} className="shrink-0">
            {onSelect ? (
              <button
                type="button"
                aria-current={version.id === currentId ? "true" : undefined}
                className="flex items-center justify-center rounded-control pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                onClick={() => onSelect(version.id)}
              >
                {chip}
              </button>
            ) : (
              chip
            )}
          </li>
        );
      })}
    </ul>
  );
}
