import { VersionChip } from "@/components/ui/version-chip";
import type { VideoVersionRow } from "@/lib/api-client";

export function VersionsTab({
  versions,
  currentId,
  onSelect,
}: {
  versions: VideoVersionRow[];
  currentId: string;
  onSelect: (versionId: string) => void;
}) {
  const ordered = [...versions].sort((a, b) => b.versionNumber - a.versionNumber);
  return (
    <ul className="flex flex-col gap-2">
      {ordered.map((version, index) => (
        <li key={version.id}>
          <button
            type="button"
            aria-label={`Open version ${version.versionNumber}`}
            aria-current={version.id === currentId ? "true" : undefined}
            onClick={() => onSelect(version.id)}
            className="flex w-full items-center justify-between gap-3 rounded-well border border-subtle p-3 text-left aria-[current=true]:bg-selected"
          >
            <VersionChip number={version.versionNumber} latest={index === 0} superseded={index > 0} />
            <span className="text-caption text-fg-muted">
              {new Date(version.createdAt).toLocaleDateString("en-GB", { dateStyle: "medium" })}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
