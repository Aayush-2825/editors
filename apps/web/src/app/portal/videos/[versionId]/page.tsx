"use client";

import * as React from "react";
import { useParams, useRouter } from "next/navigation";
import { VideoOffIcon } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { PlayerSkeleton } from "@/components/ui/skeleton";
import { ClientPortalShell } from "@/components/shell/client-portal-shell";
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
  type WorkspacePortalResponse,
} from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";
import { CLIENT_REVIEW_STATUS, WAITING_FOR_YOU } from "@/lib/review-status";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { fetchAllComments } from "@/lib/use-cursor-list";

export default function PortalVideoReviewPage() {
  const params = useParams<{ versionId: string }>();
  const router = useRouter();
  const versionId = params.versionId;

  const [portal, setPortal] = React.useState<WorkspacePortalResponse | null>(
    null,
  );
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
      // Only the workspace name is shown, so ask for no more than one video.
      api.getPortalContext(undefined, { limit: 1 }),
      api.getVideoVersionDetail(versionId),
      fetchAllComments<ClientCommentRow>(versionId),
    ])
      .then(([portalData, detailData, notes]) => {
        if (!active) return;
        // Staff who followed a portal link get the studio view instead.
        if (!("deliverable" in detailData)) {
          router.replace(
            `/projects/${encodeURIComponent(detailData.asset.projectId)}/videos/${encodeURIComponent(versionId)}`,
          );
          return;
        }
        setPortal(portalData);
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
    <ClientPortalShell
      workspaceName={portal?.workspace?.name ?? "Client Review Portal"}
    >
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
              {...commentAccess(detail.version._perm)}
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
              onPost={async (draft) => {
                await api.createVideoComment(detail.version.id, draft);
                await refreshDetail();
              }}
              onResolve={async (note, resolved) => {
                await api.setCommentResolved(note.id, resolved);
                await refreshDetail();
              }}
            />
          </>
        )}
      </div>
    </ClientPortalShell>
  );
}
