"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeftIcon } from "lucide-react";
import { RenderBar, toast } from "@repo/ui";
import { ClientPortalShell } from "@/components/shell/client-portal-shell";
import { commentAccess, externalNotes } from "@/components/review/notes";
import { ReviewHeader } from "@/components/review/review-header";
import { ReviewSurface } from "@/components/review/review-surface";
import { toPlayerVersion } from "@/lib/external-review";
import {
  api,
  getApiBaseUrl,
  type ClientVideoDetailResponse,
  type WorkspacePortalResponse,
} from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";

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
        setError(errorCopy(err));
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
              notes={externalNotes(detail.comments)}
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
