"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeftIcon } from "lucide-react";
import { canManageProjectsAndWorkflow } from "@repo/shared";
import { RenderBar, toast } from "@repo/ui";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { VideoReviewPlayer } from "@/components/video/video-review-player";
import {
  api,
  ApiClientError,
  getApiBaseUrl,
  type VideoVersionDetailResponse,
  type WorkspaceCurrentResponse,
} from "@/lib/api-client";

export default function VideoReviewPage() {
  const params = useParams<{ projectId: string; versionId: string }>();
  const router = useRouter();
  const projectId = params.projectId;
  const versionId = params.versionId;

  const [workspace, setWorkspace] = React.useState<WorkspaceCurrentResponse | null>(
    null,
  );
  const [detail, setDetail] = React.useState<VideoVersionDetailResponse | null>(
    null,
  );
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const refreshDetail = React.useCallback(async () => {
    const res = await api.getVideoVersionDetail(versionId);
    setDetail(res);
  }, [versionId]);

  React.useEffect(() => {
    let active = true;
    Promise.all([
      api.getCurrentWorkspace(),
      api.getVideoVersionDetail(versionId),
    ])
      .then(([ws, res]) => {
        if (!active) return;
        setWorkspace(ws);
        setDetail(res);
      })
      .catch((err) => {
        if (!active) return;
        setError(
          err instanceof ApiClientError ? err.message : "Could not load video.",
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [versionId]);

  const canManage = workspace
    ? canManageProjectsAndWorkflow(
        workspace.actor.role,
        workspace.actor.isPlatformAdmin,
      )
    : false;
  const apiBase = getApiBaseUrl().replace(/\/+$/, "");

  return (
    <AppStudioFrame
      mode="tenant"
      workspaceName={workspace?.workspace.name ?? "Codec Studio"}
      workspaceStatus={workspace?.workspace.status}
      breadcrumbs={[]}
      pageTitle={detail?.asset.title ?? "Video Review"}
      user={
        workspace?.actor
          ? {
              name: workspace.actor.name,
              email: workspace.actor.email,
              role: workspace.actor.role ?? undefined,
            }
          : undefined
      }
    >
      <div className="space-y-4">
        <Link
          href={`/projects/${encodeURIComponent(projectId)}`}
          className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon className="size-3.5" />
          Back to project
        </Link>

        {loading ? (
          <RenderBar label="Loading video review" />
        ) : error || !detail ? (
          <div className="rounded-md border border-border bg-card p-6 text-sm text-muted-foreground">
            {error ?? "Video not found."}
          </div>
        ) : (
          <VideoReviewPlayer
            title={detail.asset.title}
            hlsMasterUrl={`${apiBase}/api/v1/workspace/videos/versions/${encodeURIComponent(detail.version.id)}/hls/master.m3u8`}
            posterUrl={detail.posterUrl}
            version={detail.version}
            versions={detail.versions}
            comments={detail.comments}
            annotations={detail.annotations}
            approvals={detail.approvals}
            canToggleVisibility={canManage}
            canChooseVisibility={workspace?.actor.role !== "client_reviewer"}
            canDownload={
              workspace?.actor.role !== "client_reviewer" ||
              detail.version.isClientVisible
            }
            onDownload={async () => {
              const res = await api.getVideoDownloadUrl(detail.version.id);
              window.open(res.downloadUrl, "_blank", "noopener,noreferrer");
            }}
            onSelectVersion={(nextVerId) =>
              router.push(
                `/projects/${encodeURIComponent(projectId)}/videos/${encodeURIComponent(nextVerId)}`,
              )
            }
            onToggleClientVisible={async (next) => {
              await api.toggleVideoVisibility(detail.version.id, next);
              toast.success(
                next ? "Shared with client portal." : "Marked internal only.",
              );
              await refreshDetail();
            }}
            onCreateShareLink={async (input) => {
              const res = await api.createShareLink({
                scope: "video",
                assetId: detail.asset.id,
                projectId,
                ...input,
              });
              return `${window.location.origin}/share/${res.token}`;
            }}
            onPostComment={async (input) => {
              await api.createVideoComment(detail.version.id, input);
              await refreshDetail();
            }}
            onSubmitReview={async (decision, note) => {
              await api.submitVideoReview(detail.version.id, decision, note);
              toast.success(
                decision === "approved"
                  ? "Cut approved."
                  : "Changes requested.",
              );
              await refreshDetail();
            }}
          />
        )}
      </div>
    </AppStudioFrame>
  );
}
