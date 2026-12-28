"use client";

import * as React from "react";
import { commentAccess } from "@/components/review/notes";
import { PdfExport } from "@/components/storyboards/board-export";
import { OutsideBoard } from "@/components/storyboards/outside-board";
import { Button } from "@/components/ui/button";
import { ApiClientError } from "@/lib/api-client";
import { boardApi } from "@/lib/storyboard-api";
import { useCopy } from "@/lib/use-copy";
import { useGuestShare } from "@/lib/use-guest-share";
import { GuestDecide } from "./guest-decide";
import { EntryDialog } from "./guest-entry";

/** A share link of a board: the newest version the client was shown. */
export function GuestBoard() {
  const { token, share, reload } = useGuestShare();
  const { disabledCopy } = useCopy();
  const [entering, setEntering] = React.useState(false);
  if (!share.storyboard) return <p className="py-6 text-body text-fg-secondary">There is nothing to read here yet.</p>;
  const { version, comments } = share.storyboard;
  const access = share.workspaceStatus === "read_only" ? { canComment: false, commentDisabledReason: undefined } : commentAccess(version._perm, disabledCopy);
  const needsName = share.requiresGuestEntry;
  const lost = async (error: unknown) => {
    // Out of the link, or without a session any more: the page has to say so.
    if (error instanceof ApiClientError && [401, 403, 404, 410].includes(error.status)) await reload().catch(() => undefined);
  };

  return (
    <>
      <OutsideBoard
        version={version}
        comments={comments}
        canComment={access.canComment}
        commentReason={access.commentDisabledReason}
        beforeCommenting={
          needsName && share.canComment ? (
            <Button flat className="min-h-11 self-start" onClick={() => setEntering(true)}>
              Add your name to comment
            </Button>
          ) : null
        }
        onPost={async (body, frameId) => {
          try {
            await boardApi.shareNote(token, version.id, { body, frameId });
          } catch (error) {
            await lost(error);
            throw error;
          }
          await reload().catch(() => undefined);
        }}
        actions={share.mode === "review" && share.canDecide ? <GuestDecide key={version.id} version={version} /> : null}
        download={
          // The server says `download` only where the link and the version both allow it.
          version.downloadEnabled && version._perm.actions.includes("download") ? (
            needsName ? (
              <Button flat className="min-h-11 self-start" onClick={() => setEntering(true)}>
                Add your name to download a PDF
              </Button>
            ) : (
              <PdfExport request={(layout) => boardApi.shareExport(token, version.id, layout)} read={(id) => boardApi.getShareExport(token, id)} />
            )
          ) : null
        }
      />
      {entering ? <EntryDialog onClose={() => setEntering(false)} /> : null}
    </>
  );
}
