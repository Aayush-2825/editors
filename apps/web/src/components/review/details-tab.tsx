import { formatFrameTimecode } from "@repo/shared";
import type { VideoVersionDetailResponse } from "@/lib/api-client";

const REVIEW_STATUS: Record<string, string> = {
  in_preparation: "In preparation",
  awaiting_review: "Awaiting review",
  changes_requested: "Changes requested",
  approved: "Approved",
};

const ROLE: Record<string, string> = {
  agency_owner: "Owner",
  project_manager: "Project manager",
  editor: "Editor",
  scriptwriter: "Scriptwriter",
};

const label = (map: Record<string, string>, key: string) => map[key] ?? key.replaceAll("_", " ");

export function DetailsTab({ version }: { version: VideoVersionDetailResponse["version"] }) {
  const rate = version.fpsNum && version.fpsDen ? { num: version.fpsNum, den: version.fpsDen } : null;
  const rows: Array<[string, string | null]> = [
    ["Review status", version.reviewStatus ? label(REVIEW_STATUS, version.reviewStatus) : null],
    ["Frame rate", rate ? `${Number((rate.num / rate.den).toFixed(3))} fps` : null],
    ["Resolution", version.width && version.height ? `${version.width} × ${version.height}` : null],
    [
      "Duration",
      rate && version.durationFrames !== null ? formatFrameTimecode(version.durationFrames, rate) : null,
    ],
    ["File size", `${(version.fileSizeBytes / 1024 / 1024).toFixed(1)} MB`],
    [
      "Uploaded by",
      version.uploadedBy
        ? `${version.uploadedBy.name}${version.uploadedBy.role ? ` (${label(ROLE, version.uploadedBy.role)})` : ""}`
        : null,
    ],
    ["Uploaded", new Date(version.createdAt).toLocaleDateString("en-GB", { dateStyle: "medium" })],
  ];
  return (
    <dl className="flex flex-col gap-2 text-body-sm">
      {rows.map(([term, value]) => (
        <div key={term} className="flex justify-between gap-3 border-b border-subtle pb-2">
          <dt className="text-fg-muted">{term}</dt>
          <dd className="text-right text-fg-primary">{value ?? "Not available"}</dd>
        </div>
      ))}
    </dl>
  );
}
