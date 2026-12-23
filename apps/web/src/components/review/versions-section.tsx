import { Row, RowList } from "@/components/ui/row-list";
import type { VideoVersionRow } from "@/lib/api-client";
import { REVIEW_STATUS } from "@/lib/review-status";

export function VersionsSection({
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
    <RowList aria-label="All versions">
      {ordered.map((version, index) => (
        <Row
          key={version.id}
          title={`Version ${version.versionNumber}${index === 0 ? ", latest" : ""}`}
          current={version.id === currentId}
          onSelect={() => onSelect(version.id)}
          meta={
            <span className="flex items-center gap-3 text-caption">
              {version.reviewStatus ? <span>{REVIEW_STATUS[version.reviewStatus].label}</span> : null}
              {new Date(version.createdAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}
            </span>
          }
        />
      ))}
    </RowList>
  );
}
