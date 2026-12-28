"use client";

import * as React from "react";
import { VideoOffIcon } from "lucide-react";
import { commentAccess, externalNotes } from "@/components/review/notes";
import { RequestStrip } from "@/components/review/request-strip";
import { ReviewBar } from "@/components/review/review-bar";
import { ReviewHeader } from "@/components/review/review-header";
import { ReviewSurface } from "@/components/review/review-surface";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Select } from "@/components/ui/select";
import { api, ApiClientError, getApiBaseUrl } from "@/lib/api-client";
import { toPlayerVersion } from "@/lib/external-review";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { CLIENT_REVIEW_STATUS, WAITING_FOR_YOU } from "@/lib/review-status";
import { useCopy } from "@/lib/use-copy";
import { useGuestShare } from "@/lib/use-guest-share";
import { GuestBoard } from "./guest-board";
import { GuestCanvas } from "@/components/canvas-outside/guest-canvas";
import { GuestDecide } from "./guest-decide";
import { GuestScript } from "./guest-script";
import { EntryDialog, PasscodeEntry } from "./guest-entry";

/** The page of a share link: watched without an account, and a name only to write or decide. */
export function GuestReview() {
  const { token, share, reload } = useGuestShare();
  const { disabledCopy } = useCopy();
  const [chosenId, setChosenId] = React.useState<string | null>(null);
  const [entering, setEntering] = React.useState(false);

  if (share.requiresPasscode) return <PasscodeEntry />;
  if (share.scope === "script") return <GuestScript />;
  // The server calls a board link's scope "folder"; only its `storyboard` field (null or not) says it is one.
  if (share.scope === "storyboard" || share.storyboard !== undefined) return <GuestBoard />;
  if (share.scope === "canvas") return <GuestCanvas />;

  const version =
    share.versions.find(({ id }) => id === chosenId) ??
    share.versions.find(({ id }) => id === share.deliverables[0]?.currentVersion?.id) ??
    share.versions[0];
  const deliverable = share.deliverables.find(({ id }) => id === version?.deliverableId);
  if (!version || !deliverable) {
    return <EmptyState flat icon={<VideoOffIcon strokeWidth={ICON_STROKE} />} message="There is nothing to watch here yet." />;
  }

  const isReview = share.mode === "review";
  const request = isReview ? version.openRequest : null;
  const apiBase = getApiBaseUrl().replace(/\/+$/, "");
  return (
    <>
      <ReviewHeader title={deliverable.name} perm={version._perm} downloadUrl={() => api.getShareDownloadUrl(token, version.id)}>
        {share.deliverables.length > 1 ? (
          <Select
            aria-label="Video"
            className="w-auto max-w-full"
            value={deliverable.id}
            onChange={(event) => {
              const next = share.deliverables.find(({ id }) => id === event.target.value);
              setChosenId(next?.currentVersion?.id ?? share.versions.find((v) => v.deliverableId === next?.id)?.id ?? null);
            }}
          >
            {share.deliverables.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </Select>
        ) : null}
      </ReviewHeader>
      <ReviewSurface
        src={`${apiBase}/api/v1/share/${encodeURIComponent(token)}/hls/${encodeURIComponent(version.id)}/master.m3u8`}
        version={toPlayerVersion(version)}
        deliverableId={deliverable.id}
        viewer="external"
        canChooseAudience={false}
        // Read-only, the shell has said so: no composer stands there unusable.
        {...(share.workspaceStatus === "read_only" ? { canComment: false } : commentAccess(version._perm, disabledCopy))}
        beforeCommenting={
          share.requiresGuestEntry && share.canComment ? (
            <Button flat className="w-full" onClick={() => setEntering(true)}>
              Add your name to comment
            </Button>
          ) : null
        }
        presentation={!isReview}
        notes={externalNotes(share.comments.filter((comment) => comment.versionId === version.id))}
        bar={
          <>
            <ReviewBar
              versions={share.versions.filter((v) => v.deliverableId === deliverable.id)}
              currentId={version.id}
              onSelectVersion={setChosenId}
              status={version._perm.actions.includes("approve") ? WAITING_FOR_YOU : CLIENT_REVIEW_STATUS[version.reviewStatus]}
            >
              {/* By version: a press on one must not carry over to another. */}
              {isReview && share.canDecide ? <GuestDecide key={version.id} version={version} /> : null}
            </ReviewBar>
            {request ? <RequestStrip request={request} /> : null}
          </>
        }
        onPost={async (draft) => {
          try {
            await api.postShareComment(token, version.id, draft);
          } catch (error) {
            // Out of the link, or without a session any more: the page has to say so.
            if (error instanceof ApiClientError && [401, 403, 404, 410].includes(error.status)) await reload().catch(() => undefined);
            throw error;
          }
          // The note is saved, whether or not it can be read back now.
          await reload().catch(() => undefined);
        }}
        // A guest is never offered it: their `_perm` does not allow resolving.
        onResolve={async () => {}}
      />
      {entering ? <EntryDialog onClose={() => setEntering(false)} /> : null}
    </>
  );
}
