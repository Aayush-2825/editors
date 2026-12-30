"use client";

/** The staff review page: header, player with the decision bar, and one panel of Comments, Details and Versions. */
import * as React from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArchiveRestoreIcon } from "lucide-react";
import { parseAsInteger, parseAsString, useQueryStates } from "nuqs";
import { RequestAccessState } from "@/components/projects/request-access-state";
import { ShareDialog } from "@/components/share/share-dialog";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { ActionButton } from "@/components/ui/action-button";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";
import { PlayerSkeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { api, ApiClientError, getApiBaseUrl, type VideoCommentRow } from "@/lib/api-client";
import { fetchAllComments } from "@/lib/use-cursor-list";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { locked, offers } from "@/lib/perm";
import { disabledCopy, errorCopy } from "@/lib/reason-copy";
import { CLIENT_REVIEW_STATUS, REVIEW_STATUS, STAGE_LABEL } from "@/lib/review-status";
import { onSessionBoundary } from "@/lib/session-boundary";
import { DecideActions } from "./decide-actions";
import { DeliverActions } from "./deliver-actions";
import { DetailsSection } from "./details-section";
import { commentAccess, staffNotes } from "./notes";
import { OpenRequestActions, RequestReview } from "./request-review";
import { RequestStrip } from "./request-strip";
import { ReviewBar } from "./review-bar";
import { ReviewHeader } from "./review-header";
import { ReviewSurface } from "./review-surface";
import { SendToClient } from "./send-to-client";
import { VersionsSection } from "./versions-section";
import { CodecIcon } from "@/components/icons/codec-icons";

const URL_STATE = {
  f: parseAsInteger,
  c: parseAsString,
};

export function VersionPage({ projectId, versionId }: { projectId: string; versionId: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { push: say } = useToast();
  const [sharing, setSharing] = React.useState(false);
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
  // The queue lists versions by what was just done to one.
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["version"] }),
      queryClient.invalidateQueries({ queryKey: ["review-queue"] }),
    ]);
  /** Does it, says so or why not, and reads the page again either way. */
  const act = async (work: () => Promise<unknown>, done: string) => {
    try {
      await work();
      say({ message: done, tone: "success" });
    } catch (error) {
      say({ message: errorCopy(error), tone: "urgent" });
    }
    await refresh();
  };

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
    const { asset, openRequest: request } = detail;
    const perm = detail.version._perm;
    const { reviewStatus, isClientVisible, id } = detail.version;
    const canAsk = !request && detail.version.transcodeStatus === "ready" && !asset.isArchived;
    // Only what has been delivered can be reopened.
    const isDelivered = reviewStatus === "approved" && asset._perm.actions.includes("reopen");
    const word = reviewStatus ? REVIEW_STATUS[reviewStatus] : null;
    // Deliver is then the one primary action; read-only, what would ask again shows disabled beside it.
    const delivers = reviewStatus === "approved" && offers(asset._perm, "deliver");
    const status = isDelivered
      ? CLIENT_REVIEW_STATUS.delivered
      : word && { tone: word.tone, label: request ? `${word.label} · ${STAGE_LABEL[request.stage]}` : word.label };
    body = (
      <>
        <ReviewHeader
          title={asset.title}
          back={{ href: `/projects/${encodeURIComponent(projectId)}`, label: "Back to project" }}
          perm={perm}
          downloadUrl={() => api.getVideoDownloadUrl(id)}
        >
          <ActionButton
            flat
            action="set_client_visible"
            perm={perm}
            size="sm"
            onPress={() =>
              act(
                () => api.toggleVideoVisibility(id, !isClientVisible, perm.rowVersion!),
                isClientVisible ? "The client can no longer see this version." : "The client can see this version.",
              )
            }
          >
            <CodecIcon name={isClientVisible ? "client-visible" : "team-only"} className="size-4.5" />
            {isClientVisible ? "Client can see" : "Internal only"}
          </ActionButton>
          {offers(asset._perm, "share_link_create") ? (
            <Button
              flat
              size="sm"
              disabledReason={locked(asset._perm, "share_link_create") ? disabledCopy("share_link_create", "read_only") : undefined}
              onClick={() => setSharing(true)}
            >
              <CodecIcon name="share" className="size-4.5" />
              Share
            </Button>
          ) : null}
          {asset.isArchived ? (
            <ActionButton
              flat
              action="unarchive"
              perm={asset._perm}
              size="sm"
              onPress={() => act(() => api.unarchiveVideoAsset(asset.id, asset._perm.rowVersion!), "Video unarchived.")}
            >
              <ArchiveRestoreIcon aria-hidden="true" strokeWidth={ICON_STROKE} className="size-3.5" />
              Unarchive
            </ActionButton>
          ) : (
            <ActionButton
              flat
              action="archive"
              perm={asset._perm}
              size="sm"
              confirmLabel="Confirm archive"
              onPress={() => act(() => api.archiveVideoAsset(asset.id, asset._perm.rowVersion!), "Video archived.")}
            >
              <CodecIcon name="archived" className="size-4.5" />
              Archive
            </ActionButton>
          )}
        </ReviewHeader>
        {sharing ? (
          <ShareDialog
            target={{ kind: "video", projectId, assetId: asset.id, name: asset.title }}
            onClose={() => setSharing(false)}
          />
        ) : null}
        <ReviewSurface
          src={`${apiBase}/api/v1/workspace/videos/versions/${encodeURIComponent(id)}/hls/master.m3u8`}
          version={detail.version}
          deliverableId={asset.id}
          audienceScope={me ? `${me.actor.userId}:${me.workspace.id}` : undefined}
          viewer="staff"
          canChooseAudience={perm.actions.includes("comment_client")}
          {...commentAccess(perm)}
          notes={staffNotes(comments.data)}
          mentionIn={{ kind: "video", id }}
          onPost={async (draft) => {
            await api.createVideoComment(id, draft);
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
          bar={
            <>
              <ReviewBar
                versions={detail.versions}
                currentId={id}
                onSelectVersion={openVersion}
                status={status}
              >
                {request ? (
                  <DecideActions
                    versionNumber={detail.version.versionNumber}
                    perm={perm}
                    expectedRowVersion={request.rowVersion}
                    send={(input, key) => api.decideReviewRequest(request.id, input, key)}
                    refresh={refresh}
                  />
                ) : null}
                {reviewStatus === "approved" ? <DeliverActions asset={asset} version={detail.version} refresh={refresh} /> : null}
                <RequestReview version={detail.version} available={canAsk} hasPrimary={delivers} refresh={refresh} />
                <SendToClient
                  version={detail.version}
                  available={canAsk}
                  canInvite={asset._perm.actions.includes("share_link_create")}
                  hasPrimary={delivers}
                  refresh={refresh}
                />
              </ReviewBar>
              {request ? (
                <RequestStrip request={request} staff={request}>
                  <OpenRequestActions request={request} refresh={refresh} />
                </RequestStrip>
              ) : null}
            </>
          }
          sections={[
            { title: "Details", content: <DetailsSection version={detail.version} decisions={detail.decisions} /> },
            {
              title: "Versions",
              content: <VersionsSection versions={detail.versions} currentId={id} onSelect={openVersion} />,
            },
          ]}
        />
      </>
    );
  } else if (version.error ?? comments.error) {
    body = (
      <ErrorState
        flat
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
      {body}
    </AppStudioFrame>
  );
}
