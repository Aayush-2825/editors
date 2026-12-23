import { formatFrameTimecode, type StaffReviewDecisionView } from "@repo/shared";
import type { VideoVersionDetailResponse } from "@/lib/api-client";
import { REVIEW_STATUS, STAGE_LABEL } from "@/lib/review-status";
import { roleLabel } from "@/lib/role-label";

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { dateStyle: "medium" });

/** The file, then what was decided on this version and why. */
export function DetailsSection({
  version,
  decisions,
}: {
  version: VideoVersionDetailResponse["version"];
  decisions: readonly StaffReviewDecisionView[];
}) {
  const rate = version.fpsNum && version.fpsDen ? { num: version.fpsNum, den: version.fpsDen } : null;
  const rows: Array<[string, string | null]> = [
    ["Review status", version.reviewStatus ? REVIEW_STATUS[version.reviewStatus].label : null],
    ["Frame rate", rate ? `${Number((rate.num / rate.den).toFixed(3))} fps` : null],
    ["Resolution", version.width && version.height ? `${version.width} × ${version.height}` : null],
    ["Duration", rate && version.durationFrames !== null ? formatFrameTimecode(version.durationFrames, rate) : null],
    ["File size", `${(version.fileSizeBytes / 1024 / 1024).toFixed(1)} MB`],
    [
      "Uploaded by",
      version.uploadedBy
        ? `${version.uploadedBy.name}${version.uploadedBy.role ? ` (${roleLabel(version.uploadedBy.role)})` : ""}`
        : null,
    ],
    ["Uploaded", day(version.createdAt)],
  ];
  return (
    <div className="flex flex-col gap-4 text-body-sm">
      <dl className="flex flex-col gap-2">
        {rows.map(([term, value]) => (
          <div key={term} className="flex justify-between gap-3">
            <dt className="text-fg-secondary">{term}</dt>
            <dd className="text-right text-fg-primary">{value ?? "Not available"}</dd>
          </div>
        ))}
      </dl>
      {decisions.length ? (
        <ul aria-label="Decisions" className="flex flex-col gap-3">
          {decisions.map((decision) => (
            <li key={`${decision.requestId}:${decision.createdAt}:${decision.by.name}`} className="flex flex-col gap-1">
              <span className="text-fg-primary">
                {`${decision.by.name} ${decision.decision === "approve" ? "approved" : "asked for changes"}`}
              </span>
              <span className="text-caption text-fg-secondary">{`${STAGE_LABEL[decision.stage]} review · ${day(decision.createdAt)}`}</span>
              {decision.reason ? <p className="whitespace-pre-wrap text-fg-primary">{decision.reason}</p> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
