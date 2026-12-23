import Link from "next/link";
import { flatButtonVariants } from "@/components/ui/button";
import { Section } from "@/components/ui/section";
import { StatusLabel } from "@/components/ui/status-label";
import { ThumbnailFrame } from "@/components/ui/thumbnail-frame";
import { dueText } from "@/lib/hierarchy";
import { watchHref, type PortalVideo } from "@/lib/portal";
import { WAITING_FOR_YOU } from "@/lib/review-status";
import { VideoRow } from "./video-row";

const dueOf = ({ version }: PortalVideo) => version?.openRequest?.dueAt ?? null;
const byDue = (a: PortalVideo, b: PortalVideo) => (dueOf(a) ?? "9999").localeCompare(dueOf(b) ?? "9999");

/** What this person is asked to decide, the most urgent first and large (DESIGN_SYSTEM 6.7). */
export function WaitingForYou({ videos, projectName }: { videos: PortalVideo[]; projectName: (id: string) => string }) {
  const [first, ...others] = videos.filter(({ version }) => version?._perm.actions.includes("approve")).sort(byDue);
  if (!first?.version) {
    return (
      <div className="flex flex-col gap-1">
        <h1 className="text-h2 text-fg-strong">{"You're all caught up"}</h1>
        <p className="text-fg-secondary">When a version is ready for your review, it is shown here.</p>
      </div>
    );
  }
  const due = dueText(dueOf(first));
  return (
    <>
      <section aria-labelledby="ready-for-review" className="flex flex-col gap-3">
        <h1 id="ready-for-review" className="text-h2 text-fg-strong">
          Ready for your review
        </h1>
        <div className="grid gap-4 md:grid-cols-2 md:items-center md:gap-6">
          <ThumbnailFrame flat src={first.version.posterUrl} version={first.version.versionNumber} />
          <div className="flex min-w-0 flex-col items-start gap-2">
            <p className="text-body text-fg-secondary">{projectName(first.deliverable.projectId)}</p>
            <h2 className="max-w-full text-h2 break-words text-fg-strong">{first.deliverable.name}</h2>
            <StatusLabel status={WAITING_FOR_YOU.tone} label={WAITING_FOR_YOU.label} className="text-body" />
            {due ? <p className="text-body text-fg-secondary">{due}</p> : null}
            <Link href={watchHref(first.version.id)} className={flatButtonVariants({ variant: "primary", className: "mt-2 max-sm:w-full" })}>
              Watch &amp; review
            </Link>
          </div>
        </div>
      </section>
      {others.length ? (
        <Section title="Also waiting on you" count={others.length}>
          <ul aria-label="Also waiting on you" className="divide-y divide-subtle">
            {others.map((video) => (
              <VideoRow key={video.id} video={video} facts={[projectName(video.deliverable.projectId), dueText(dueOf(video))]} />
            ))}
          </ul>
        </Section>
      ) : null}
    </>
  );
}
