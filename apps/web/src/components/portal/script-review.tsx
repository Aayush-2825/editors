"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { DecideActions } from "@/components/review/decide-actions";
import { commentAccess } from "@/components/review/notes";
import { OutsideScript } from "@/components/review/script-outside";
import { flatButtonVariants } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";
import { SkeletonRows } from "@/components/ui/skeleton";
import { api } from "@/lib/api-client";
import { toVersionNote } from "@/lib/script-wire";
import { useCopy } from "@/lib/use-copy";
import { fetchAll } from "@/lib/use-cursor-list";

/** `/portal/scripts/:versionId`: a client reads a script, comments and decides. */
export function PortalScriptReview({ versionId }: { versionId: string }) {
  const router = useRouter();
  const client = useQueryClient();
  const { errorCopy, disabledCopy } = useCopy();
  const key = ["portal", "script", versionId];
  const read = useQuery({
    queryKey: key,
    queryFn: async () => {
      const [detail, comments] = await Promise.all([
        api.getOutsideScriptVersion(versionId),
        fetchAll(
          ({ cursor, limit }) => api.listScriptVersionComments(versionId, { cursor, limit }),
          (page) => page.comments,
          Number.POSITIVE_INFINITY,
        ),
      ]);
      return { ...detail, comments: comments.items.map(toVersionNote) };
    },
    staleTime: 0,
  });
  // The team gets no `videos` here: someone of the studio followed a client's link.
  const staffScriptId = read.data && !read.data.videos ? (read.data.version as unknown as { scriptId: string }).scriptId : null;
  React.useEffect(() => {
    if (staffScriptId) router.replace(`/scripts/${encodeURIComponent(staffScriptId)}?version=${encodeURIComponent(versionId)}`);
  }, [staffScriptId, versionId, router]);

  if (read.error) return <ErrorState flat message={errorCopy(read.error, "Could not load this script.")} onRetry={() => void read.refetch()} />;
  if (!read.data || staffScriptId) return <SkeletonRows />;
  const { version, videos, comments } = read.data;
  const request = version.openRequest;
  const refresh = () => client.invalidateQueries({ queryKey: ["portal"] });

  return (
    <div className="flex flex-col gap-4">
      <Link href="/portal" className={flatButtonVariants({ variant: "ghost", size: "sm", className: "self-start" })}>
        Back to your work
      </Link>
      <OutsideScript
        version={version}
        notes={comments}
        {...commentAccessOf(version._perm, disabledCopy)}
        videoOf={(deliverableId, shown) => {
          const deliverable = videos.deliverables.find(({ id }) => id === deliverableId);
          const video = videos.versions.find(({ id }) => id === shown) ?? videos.versions.find((row) => row.deliverableId === deliverableId);
          return deliverable && video
            ? { name: deliverable.name, versionNumber: video.versionNumber, posterUrl: video.posterUrl, href: `/portal/videos/${encodeURIComponent(video.id)}` }
            : undefined;
        }}
        mentionIn={{ kind: "script_version", id: version.id }}
        onPost={async (body, blockId, mentions) => {
          await api.createScriptVersionComment(version.id, { body, blockId, ...(mentions ? { mentions } : {}) });
          await refresh();
        }}
        actions={
          request ? (
            <DecideActions
              versionNumber={version.versionNumber}
              perm={version._perm}
              send={(input, idempotencyKey) => api.decideReviewRequest(request.id, input, idempotencyKey)}
              refresh={refresh}
            />
          ) : null
        }
        request={request?.message ? <p className="max-w-prose whitespace-pre-wrap text-body text-fg-primary">{request.message}</p> : null}
      />
    </div>
  );
}

const commentAccessOf = (perm: Parameters<typeof commentAccess>[0], copy: Parameters<typeof commentAccess>[1]) => {
  const { canComment, commentDisabledReason } = commentAccess(perm, copy);
  return { canComment, commentReason: commentDisabledReason };
};
