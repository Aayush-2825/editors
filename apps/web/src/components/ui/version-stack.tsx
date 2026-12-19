import { cn } from "@/lib/cn";
import { VersionChip } from "./version-chip";

export interface VersionStackProps {
  versions: ReadonlyArray<{ id: string; versionNumber: number }>;
  currentId?: string;
  /** Without it the stack is a read-only summary. */
  onSelect?: (id: string) => void;
  className?: string;
}

/** Versions newest first; the latest is marked and the older ones say "Superseded". */
export function VersionStack({ versions, currentId, onSelect, className }: VersionStackProps) {
  const ordered = [...versions].sort((a, b) => b.versionNumber - a.versionNumber);
  return (
    <ul aria-label="Versions" className={cn("flex flex-wrap items-center gap-1.5", className)}>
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
          <li key={version.id}>
            {onSelect ? (
              <button
                type="button"
                aria-current={version.id === currentId ? "true" : undefined}
                className="rounded-full"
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
