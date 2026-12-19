"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeftIcon } from "lucide-react";
import { RenderBar, toast } from "@repo/ui";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { commentAccess, staffNotes } from "@/components/review/notes";
import { ReviewHeader } from "@/components/review/review-header";
import { ReviewSurface } from "@/components/review/review-surface";
import { ShareDialog } from "@/components/review/share-dialog";
import { ActionButton } from "@/components/ui/action-button";
import {
  api,
  getApiBaseUrl,
  type VideoVersionDetailResponse,
  type WorkspaceCurrentResponse,
} from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";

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
    if ("asset" in res) setDetail(res);
  }, [versionId]);

  React.useEffect(() => {
    let active = true;
    Promise.all([
      api.getCurrentWorkspace(),
      api.getVideoVersionDetail(versionId),
    ])
      .then(([ws, res]) => {
        if (!active) return;
        // A client who followed a studio link gets the client view instead.
        if (!("asset" in res)) {
          router.replace(`/portal/videos/${encodeURIComponent(versionId)}`);
          return;
        }
        setWorkspace(ws);
        setDetail(res);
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

  const can = detail?.version._perm.actions ?? [];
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
          <>
            <ReviewHeader
              title={detail.asset.title}
              versions={detail.versions}
              currentId={detail.version.id}
              onSelectVersion={(nextVerId) =>
                router.push(
                  `/projects/${encodeURIComponent(projectId)}/videos/${encodeURIComponent(nextVerId)}`,
                )
              }
              perm={detail.version._perm}
              downloadUrl={() => api.getVideoDownloadUrl(detail.version.id)}
            >
              <ActionButton
                action="set_client_visible"
                perm={detail.version._perm}
                variant="secondary"
                size="sm"
                onPress={async () => {
                  const next = !detail.version.isClientVisible;
                  try {
                    await api.toggleVideoVisibility(detail.version.id, next);
                    toast.success(next ? "Shared with client portal." : "Marked internal only.");
                    await refreshDetail();
                  } catch (err) {
                    toast.error(errorCopy(err));
                  }
                }}
              >
                {detail.version.isClientVisible ? "Client visible" : "Internal only"}
              </ActionButton>
              {detail.asset._perm.actions.includes("share_link_create") ? (
                <ShareDialog
                  onCreateShareLink={async (input) => {
                    const res = await api.createShareLink({
                      scope: "video",
                      assetId: detail.asset.id,
                      projectId,
                      ...input,
                    });
                    return `${window.location.origin}/share/${res.token}`;
                  }}
                />
              ) : null}
            </ReviewHeader>
            <ReviewSurface
              src={`${apiBase}/api/v1/workspace/videos/versions/${encodeURIComponent(detail.version.id)}/hls/master.m3u8`}
              version={detail.version}
              deliverableId={detail.asset.id}
              viewer="staff"
              canChooseAudience={can.includes("comment_client")}
              {...commentAccess(detail.version._perm)}
              notes={staffNotes(detail.comments)}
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
    </AppStudioFrame>
  );
}
