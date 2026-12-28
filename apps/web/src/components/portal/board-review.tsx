"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { DecideActions } from "@/components/review/decide-actions";
import { commentAccess } from "@/components/review/notes";
import { OutsideBoard } from "@/components/storyboards/outside-board";
import { flatButtonVariants } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";
import { SkeletonRows } from "@/components/ui/skeleton";
import { api, ApiClientError } from "@/lib/api-client";
import { boardApi } from "@/lib/storyboard-api";
import { useCopy } from "@/lib/use-copy";
import { fetchAll } from "@/lib/use-cursor-list";

/** `/portal/storyboards/:versionId`: a client reads a board, comments and decides. */
export function PortalBoardReview({ versionId }: { versionId: string }) {
  const client = useQueryClient();
  const router = useRouter();
  const { errorCopy, disabledCopy } = useCopy();
  const read = useQuery({
    queryKey: ["portal", "board", versionId],
    queryFn: async () => {
      const [{ version }, comments] = await Promise.all([
        boardApi.portalVersion(versionId),
        fetchAll((page) => boardApi.portalNotes(versionId, page), (page) => page.comments, Number.POSITIVE_INFINITY),
      ]);
      return { version, comments: comments.items };
    },
    staleTime: 0,
  });
  // Someone of the studio followed a client's link: the team reads a version on the board's page.
  const gone = read.error instanceof ApiClientError && read.error.status === 404;
  const staff = useQuery({ queryKey: ["portal", "board-owner", versionId], queryFn: () => boardApi.getVersion(versionId), enabled: gone, retry: false });
  const staffBoard = staff.data?.version.storyboardId;
  React.useEffect(() => {
    if (staffBoard) router.replace(`/storyboards/${encodeURIComponent(staffBoard)}?version=${encodeURIComponent(versionId)}`);
  }, [staffBoard, versionId, router]);

  if (read.error && !(gone && staff.isPending) && !staffBoard) {
    return <ErrorState flat message={errorCopy(read.error, "Could not load this storyboard.")} onRetry={() => void read.refetch()} />;
  }
  if (!read.data) return <SkeletonRows />;
  const { version, comments } = read.data;
  const request = version.openRequest;
  const refresh = () => client.invalidateQueries({ queryKey: ["portal"] });
  const { canComment, commentDisabledReason } = commentAccess(version._perm, disabledCopy);

  return (
    <div className="flex flex-col gap-4">
      <Link href="/portal" className={flatButtonVariants({ variant: "ghost", size: "sm", className: "self-start" })}>
        Back to your work
      </Link>
      <OutsideBoard
        version={version}
        comments={comments}
        canComment={canComment}
        commentReason={commentDisabledReason}
        onPost={async (body, frameId) => {
          await boardApi.addVersionNote(version.id, { body, frameId });
          await refresh();
        }}
        actions={
          request ? (
            <DecideActions versionNumber={version.versionNumber} perm={version._perm} send={(input, key) => api.decideReviewRequest(request.id, input, key)} refresh={refresh} />
          ) : null
        }
      />
    </div>
  );
}
