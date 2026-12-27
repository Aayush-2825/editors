"use client";

import * as React from "react";
import { useParams, useRouter } from "next/navigation";
import { VideoOffIcon } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { PlayerSkeleton } from "@/components/ui/skeleton";
import { commentAccess, externalNotes } from "@/components/review/notes";
import { DecideActions } from "@/components/review/decide-actions";
import { RequestStrip } from "@/components/review/request-strip";
import { ReviewBar } from "@/components/review/review-bar";
import { ReviewHeader } from "@/components/review/review-header";
import { ReviewSurface } from "@/components/review/review-surface";
import { toPlayerVersion } from "@/lib/external-review";
import {
  api,
  ApiClientError,
  getApiBaseUrl,
  type ClientCommentRow,
  type ClientVideoDetailResponse,
} from "@/lib/api-client";
import { useCopy } from "@/lib/use-copy";
import { CLIENT_REVIEW_STATUS, WAITING_FOR_YOU } from "@/lib/review-status";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { fetchAllComments } from "@/lib/use-cursor-list";

export default function PortalVideoReviewPage() {
  const params = useParams<{ versionId: string }>();
  const router = useRouter();
  const versionId = params.versionId;

  const { errorCopy, disabledCopy } = useCopy();
  const [detail, setDetail] =
    React.useState<ClientVideoDetailResponse | null>(null);
  const [comments, setComments] = React.useState<ClientCommentRow[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<unknown>(null);
  const [attempt, setAttempt] = React.useState(0);

  const refreshDetail = React.useCallback(async () => {
    const [res, notes] = await Promise.all([
      api.getVideoVersionDetail(versionId),
      fetchAllComments<ClientCommentRow>(versionId),
    ]);
    if ("deliverable" in res) setDetail(res);
    setComments(notes);
  }, [versionId]);

  React.useEffect(() => {
    let active = true;
    Promise.all([
      api.getVideoVersionDetail(versionId),
      fetchAllComments<ClientCommentRow>(versionId),
    ])
      .then(([detailData, notes]) => {
        if (!active) return;
        // Staff who followed a portal link get the studio view instead.
        if (!("deliverable" in detailData)) {
          router.replace(
            `/projects/${encodeURIComponent(detailData.asset.projectId)}/videos/${encodeURIComponent(versionId)}`,
          );
          return;
        }
        setDetail(detailData);
        setComments(notes);
      })
      .catch((err) => {
        if (!active) return;
        setError(err);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [router, versionId, attempt]);

  const apiBase = getApiBaseUrl();
  const request = detail?.version.openRequest ?? null;

  return (
    <div>
      {loading ? (
        <PlayerSkeleton />
      ) : error instanceof ApiClientError && (error.status === 403 || error.status === 404) ? (
        <EmptyState
          flat
          icon={<VideoOffIcon strokeWidth={ICON_STROKE} />}
          message="This video is not available to you."
        />
      ) : error || !detail ? (
        <ErrorState
          flat
          message={errorCopy(error)}
          onRetry={() => {
            setError(null);
            setLoading(true);
            setAttempt((n) => n + 1);
          }}
        />
      ) : (
        <>
          <ReviewHeader
            title={detail.deliverable.name}
            back={{ href: "/portal", label: "Back to all videos" }}
            perm={detail.version._perm}
            downloadUrl={() => api.getVideoDownloadUrl(detail.version.id)}
          />
          <ReviewSurface
            src={`${apiBase}/api/v1/workspace/videos/versions/${encodeURIComponent(detail.version.id)}/hls/master.m3u8`}
            version={toPlayerVersion(detail.version)}
            deliverableId={detail.deliverable.id}
            viewer="external"
            canChooseAudience={false}
            {...commentAccess(detail.version._perm, disabledCopy)}
            notes={externalNotes(comments)}
            bar={
              <>
                <ReviewBar
                  versions={detail.versions}
                  currentId={detail.version.id}
                  onSelectVersion={(next) => router.push(`/portal/videos/${encodeURIComponent(next)}`)}
                  status={
                    detail.version._perm.actions.includes("approve")
                      ? WAITING_FOR_YOU
                      : CLIENT_REVIEW_STATUS[detail.version.reviewStatus]
                  }
                >
                  {request ? (
                    <DecideActions
                      versionNumber={detail.version.versionNumber}
                      perm={detail.version._perm}
                      send={(input, key) => api.decideReviewRequest(request.id, input, key)}
                      refresh={refreshDetail}
                    />
                  ) : null}
                </ReviewBar>
                {request ? <RequestStrip request={request} /> : null}
              </>
            }
            mentionIn={{ kind: "video", id: detail.version.id }}
            onPost={async (draft) => {
              await api.createVideoComment(detail.version.id, draft);
              // The note is saved, whether or not it can be read back now.
              await refreshDetail().catch(() => undefined);
            }}
            onResolve={async (note, resolved) => {
              await api.setCommentResolved(note.id, resolved);
              await refreshDetail().catch(() => undefined);
            }}
          />
        </>
      )}
    </div>
  );
}
