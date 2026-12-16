"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeftIcon } from "lucide-react";
import { RenderBar, toast } from "@repo/ui";
import { ClientPortalShell } from "@/components/portal/client-portal-shell";
import { VideoReviewPlayer } from "@/components/video/video-review-player";
import { toPlayerAnnotations, toPlayerComments, toPlayerVersion } from "@/lib/external-review";
import {
  api,
  ApiClientError,
  getApiBaseUrl,
  type ClientVideoDetailResponse,
  type WorkspacePortalResponse,
} from "@/lib/api-client";

export default function PortalVideoReviewPage() {
  const params = useParams<{ versionId: string }>();
  const router = useRouter();
  const versionId = params.versionId;

  const [portal, setPortal] = React.useState<WorkspacePortalResponse | null>(
    null,
  );
  const [detail, setDetail] =
    React.useState<ClientVideoDetailResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const refreshDetail = React.useCallback(async () => {
    const res = await api.getVideoVersionDetail(versionId);
    if ("deliverable" in res) setDetail(res);
  }, [versionId]);

  React.useEffect(() => {
    let active = true;
    Promise.all([
      api.getPortalContext(),
      api.getVideoVersionDetail(versionId),
    ])
      .then(([portalData, detailData]) => {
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
      })
      .catch((err) => {
        if (!active) return;
        setError(
          err instanceof ApiClientError
            ? err.message
            : "This deliverable is not available in your Client Portal.",
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [router, versionId]);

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
          <RenderBar label="Loading video review" />
        ) : error || !detail ? (
          <div className="rounded-md border border-border bg-card p-6 text-sm text-muted-foreground">
            {error ?? "Video not found."}
          </div>
        ) : (
          <VideoReviewPlayer
            title={detail.deliverable.name}
            hlsMasterUrl={`${apiBase}/api/v1/workspace/videos/versions/${encodeURIComponent(detail.version.id)}/hls/master.m3u8`}
            posterUrl={detail.version.posterUrl}
            version={toPlayerVersion(detail.version)}
            versions={detail.versions}
            comments={toPlayerComments(detail.comments, detail.version)}
            annotations={toPlayerAnnotations(detail.comments, detail.version)}
            openRequest={null}
            canComment={detail.version._perm.actions.includes("comment")}
            canDownload={detail.version._perm.actions.includes("download")}
            onDownload={async () => {
              const res = await api.getVideoDownloadUrl(detail.version.id);
              window.open(res.downloadUrl, "_blank", "noopener,noreferrer");
            }}
            onSelectVersion={(nextVerId) =>
              router.push(`/portal/videos/${encodeURIComponent(nextVerId)}`)
            }
            onPostComment={async (input) => {
              await api.createVideoComment(detail.version.id, input);
              await refreshDetail();
            }}
          />
        )}
      </div>
    </ClientPortalShell>
  );
}
