"use client";

/** The staff review page: header, player and the Comments, Details and Versions tabs. */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArchiveIcon, ArchiveRestoreIcon, ArrowLeftIcon } from "lucide-react";
import { parseAsInteger, parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import { toast } from "@repo/ui";
import { RequestAccessState } from "@/components/projects/request-access-state";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { ActionButton } from "@/components/ui/action-button";
import { ErrorState } from "@/components/ui/error-state";
import { PlayerSkeleton } from "@/components/ui/skeleton";
import { api, ApiClientError, getApiBaseUrl, type VideoCommentRow } from "@/lib/api-client";
import { fetchAllComments } from "@/lib/use-cursor-list";
import { errorCopy } from "@/lib/reason-copy";
import { onSessionBoundary } from "@/lib/session-boundary";
import { DetailsTab } from "./details-tab";
import { commentAccess, staffNotes } from "./notes";
import { ReviewHeader } from "./review-header";
import { ReviewSurface } from "./review-surface";
import { ShareDialog } from "./share-dialog";
import { VersionsTab } from "./versions-tab";

const TABS = ["comments", "details", "versions"] as const;
const URL_STATE = {
  tab: parseAsStringLiteral(TABS).withDefault("comments"),
  f: parseAsInteger,
  c: parseAsString,
};

export function VersionPage({ projectId, versionId }: { projectId: string; versionId: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [url, setUrl] = useQueryStates(URL_STATE);

  const workspace = useQuery({ queryKey: ["review-workspace"], queryFn: () => api.getCurrentWorkspace() });
  const version = useQuery({
    queryKey: ["version", versionId],
    queryFn: () => api.getVideoVersionDetail(versionId),
    refetchOnWindowFocus: "always",
  });
  // Every page of them: the timeline places them all. Under "version", so `refresh` reads them again.
  const comments = useQuery({
    queryKey: ["version", versionId, "comments"],
    queryFn: ({ signal }) => fetchAllComments<VideoCommentRow>(versionId, signal),
    refetchOnWindowFocus: "always",
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["version"] });

  // A client who followed a studio link gets the client view instead.
  const isClientView = version.data !== undefined && !("asset" in version.data);
  React.useEffect(() => {
    if (isClientView) router.replace(`/portal/videos/${encodeURIComponent(versionId)}`);
  }, [isClientView, router, versionId]);

  const detail = version.data && "asset" in version.data ? version.data : null;
  const refused =
    version.error instanceof ApiClientError && (version.error.status === 403 || version.error.status === 404);
  const apiBase = getApiBaseUrl().replace(/\/+$/, "");
  const openVersion = (id: string) =>
    router.push(`/projects/${encodeURIComponent(projectId)}/videos/${encodeURIComponent(id)}`);
  const onPausedFrame = React.useCallback((f: number) => void setUrl({ f }), [setUrl]);

  // A 401 removes the queries above. Rendering again asks once more, and that
  // refusal is what reaches the screen. Sign-out must not ask at all.
  const [, renderAgain] = React.useReducer((count: number) => count + 1, 0);
  React.useEffect(
    () => onSessionBoundary((boundary) => boundary === "unauthorized" && renderAgain()),
    [],
  );
  const me = workspace.data;

  let body: React.ReactNode;
  if (refused) {
    body = <RequestAccessState projectId={projectId} fallback="This video is not available to you." />;
    // The composer needs to know who is signed in before it recalls an audience.
  } else if (detail && comments.data && !workspace.isPending) {
    const perm = detail.version._perm;
    body = (
      <>
        <ReviewHeader
          title={detail.asset.title}
          versions={detail.versions}
          currentId={detail.version.id}
          onSelectVersion={openVersion}
          perm={perm}
          downloadUrl={() => api.getVideoDownloadUrl(detail.version.id)}
        >
          <ActionButton
            action="set_client_visible"
            perm={perm}
            variant="secondary"
            size="sm"
            onPress={async () => {
              const next = !detail.version.isClientVisible;
              try {
                await api.toggleVideoVisibility(detail.version.id, next, perm.rowVersion!);
                toast.success(next ? "Shared with client portal." : "Marked internal only.");
              } catch (error) {
                toast.error(errorCopy(error));
              }
              await refresh();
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
          {detail.asset.isArchived ? (
            <ActionButton
              action="unarchive"
              perm={detail.asset._perm}
              variant="secondary"
              size="sm"
              onPress={async () => {
                try {
                  await api.unarchiveVideoAsset(detail.asset.id, detail.asset._perm.rowVersion!);
                  toast.success("Video unarchived.");
                } catch (error) {
                  toast.error(errorCopy(error));
                }
                await refresh();
              }}
            >
              <ArchiveRestoreIcon aria-hidden="true" className="size-3.5" />
              Unarchive
            </ActionButton>
          ) : (
            <ActionButton
              action="archive"
              perm={detail.asset._perm}
              variant="secondary"
              size="sm"
              confirmLabel="Confirm archive"
              onPress={async () => {
                try {
                  await api.archiveVideoAsset(detail.asset.id, detail.asset._perm.rowVersion!);
                  toast.success("Video archived.");
                } catch (error) {
                  toast.error(errorCopy(error));
                }
                await refresh();
              }}
            >
              <ArchiveIcon aria-hidden="true" className="size-3.5" />
              Archive
            </ActionButton>
          )}
        </ReviewHeader>
        <ReviewSurface
          src={`${apiBase}/api/v1/workspace/videos/versions/${encodeURIComponent(detail.version.id)}/hls/master.m3u8`}
          version={detail.version}
          deliverableId={detail.asset.id}
          audienceScope={me ? `${me.actor.userId}:${me.workspace.id}` : undefined}
          viewer="staff"
          canChooseAudience={perm.actions.includes("comment_client")}
          {...commentAccess(perm)}
          notes={staffNotes(comments.data)}
          onPost={async (draft) => {
            await api.createVideoComment(detail.version.id, draft);
            await refresh();
          }}
          onResolve={async (note, resolved) => {
            await api.setCommentResolved(note.id, resolved);
            await refresh();
          }}
          initialFrame={url.f}
          initialNoteId={url.c}
          onPausedFrame={onPausedFrame}
          onSelectNote={(c) => void setUrl({ c })}
          tabs={{
            value: url.tab,
            onChange: (tab) => void setUrl({ tab: TABS.find((t) => t === tab) ?? "comments" }),
            items: [
              { value: "details", label: "Details", content: <DetailsTab version={detail.version} /> },
              {
                value: "versions",
                label: "Versions",
                content: (
                  <VersionsTab versions={detail.versions} currentId={detail.version.id} onSelect={openVersion} />
                ),
              },
            ],
          }}
        />
      </>
    );
  } else if (version.error ?? comments.error) {
    body = (
      <ErrorState
        message={errorCopy(version.error ?? comments.error)}
        onRetry={() => void Promise.all([version.refetch(), comments.refetch()])}
      />
    );
  } else {
    body = <PlayerSkeleton />;
  }

  return (
    <AppStudioFrame
      mode="tenant"
      workspaceName={me?.workspace.name ?? "Codec Studio"}
      workspaceStatus={me?.workspace.status}
      breadcrumbs={[]}
      pageTitle={detail?.asset.title ?? "Video Review"}
      user={
        me?.actor ? { name: me.actor.name, email: me.actor.email, role: me.actor.role ?? undefined } : undefined
      }
    >
      <div className="space-y-4">
        <Link
          href={`/projects/${encodeURIComponent(projectId)}`}
          className="inline-flex items-center gap-1.5 text-caption text-fg-muted hover:text-fg-strong"
        >
          <ArrowLeftIcon aria-hidden="true" className="size-3.5" />
          Back to project
        </Link>
        {body}
      </div>
    </AppStudioFrame>
  );
}
