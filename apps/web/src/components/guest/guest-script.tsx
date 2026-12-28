"use client";

import * as React from "react";
import { commentAccess } from "@/components/review/notes";
import { OutsideScript } from "@/components/review/script-outside";
import { Button } from "@/components/ui/button";
import { api, ApiClientError } from "@/lib/api-client";
import { toVersionNote } from "@/lib/script-wire";
import { useCopy } from "@/lib/use-copy";
import { useGuestShare } from "@/lib/use-guest-share";
import { GuestDecide } from "./guest-decide";
import { EntryDialog } from "./guest-entry";

/** A share link of a script: the newest version the client was shown. */
export function GuestScript() {
  const { token, share, reload } = useGuestShare();
  const { disabledCopy } = useCopy();
  const [entering, setEntering] = React.useState(false);
  if (!share.script) return <p className="py-6 text-body text-fg-secondary">There is nothing to read here yet.</p>;
  const { version, comments } = share.script;
  const access = share.workspaceStatus === "read_only" ? { canComment: false, commentDisabledReason: undefined } : commentAccess(version._perm, disabledCopy);

  return (
    <>
      <OutsideScript
        version={version}
        notes={comments.map(toVersionNote)}
        canComment={access.canComment}
        commentReason={access.commentDisabledReason}
        videoOf={(deliverableId, shown) => {
          const deliverable = share.deliverables.find(({ id }) => id === deliverableId);
          if (!deliverable) return undefined;
          const video = share.versions.find(({ id }) => id === shown) ?? share.versions.find((row) => row.deliverableId === deliverableId);
          return { name: deliverable.name, versionNumber: video?.versionNumber ?? null };
        }}
        beforeCommenting={
          share.requiresGuestEntry && share.canComment ? (
            <Button flat className="self-start" onClick={() => setEntering(true)}>
              Add your name to comment
            </Button>
          ) : null
        }
        onPost={async (body, blockId) => {
          try {
            await api.postShareScriptComment(token, version.id, { body, blockId });
          } catch (error) {
            if (error instanceof ApiClientError && [401, 403, 404, 410].includes(error.status)) await reload().catch(() => undefined);
            throw error;
          }
          await reload().catch(() => undefined);
        }}
        actions={share.mode === "review" && share.canDecide ? <GuestDecide key={version.id} version={version} /> : null}
        request={version.openRequest?.message ? <p className="max-w-prose whitespace-pre-wrap text-body text-fg-primary">{version.openRequest.message}</p> : null}
      />
      {entering ? <EntryDialog onClose={() => setEntering(false)} /> : null}
    </>
  );
}
