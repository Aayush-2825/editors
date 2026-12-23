import Link from "next/link";
import { StatusLabel } from "@/components/ui/status-label";
import { ThumbnailFrame } from "@/components/ui/thumbnail-frame";
import { watchHref, type PortalVideo } from "@/lib/portal";
import { CLIENT_REVIEW_STATUS, WAITING_FOR_YOU } from "@/lib/review-status";

/** A video in a list: its picture, its name and where it stands. The whole row opens it. */
export function VideoRow({ video: { deliverable, version }, facts = [] }: { video: PortalVideo; facts?: (string | null)[] }) {
  const status = version?._perm.actions.includes("approve")
    ? WAITING_FOR_YOU
    : deliverable.status && CLIENT_REVIEW_STATUS[deliverable.status];
  const words = facts.filter(Boolean).join(" · ");
  const content = (
    <>
      <div className="w-24 shrink-0 sm:w-32">
        <ThumbnailFrame flat src={version?.posterUrl} version={version?.versionNumber} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
        <span className="max-w-full truncate text-body-lg text-fg-primary">{deliverable.name}</span>
        {words ? <span className="max-w-full truncate text-body text-fg-secondary">{words}</span> : null}
        {status ? <StatusLabel status={status.tone} label={status.label} className="text-body" /> : null}
      </div>
    </>
  );
  return (
    <li>
      {version ? (
        <Link href={watchHref(version.id)} className="flex items-center gap-3 rounded-control py-2 hover:bg-raised">
          {content}
        </Link>
      ) : (
        <div className="flex items-center gap-3 py-2">{content}</div>
      )}
    </li>
  );
}
