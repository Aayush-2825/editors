"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeftIcon, VideoOffIcon } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { PlayerSkeleton } from "@/components/ui/skeleton";
import { ClientPortalShell } from "@/components/shell/client-portal-shell";
import { commentAccess, externalNotes } from "@/components/review/notes";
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

  return (
    <ClientPortalShell
      workspaceName={portal?.workspace?.name ?? "Client Review Portal"}
    >
      <div className="space-y-4">
        <Link
          href="/portal"
          className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon className="size-3.5" />
          Back to Client Portal
        </Link>

        {loading ? (
          <PlayerSkeleton />
        ) : error instanceof ApiClientError && (error.status === 403 || error.status === 404) ? (
          <EmptyState
            icon={<VideoOffIcon aria-hidden="true" className="size-5" />}
            message="This video is not available to you."
          />
        ) : error || !detail ? (
          <ErrorState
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
              versions={detail.versions}
              currentId={detail.version.id}
              onSelectVersion={(nextVerId) => router.push(`/portal/videos/${encodeURIComponent(nextVerId)}`)}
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
