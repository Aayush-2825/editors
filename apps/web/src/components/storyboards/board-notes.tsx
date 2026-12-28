"use client";

/**
 * Comments of a board: on the live draft, the team's, and on a published version. The server
 * takes no mentions for a board, so the box offers none.
 */
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ErrorState } from "@/components/ui/error-state";
import { SkeletonRows } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";
import { boardApi } from "@/lib/storyboard-api";
import { fetchAll } from "@/lib/use-cursor-list";
import { useKept, type Kept } from "@/lib/use-kept";
import { CLIENT_WARNING } from "@/components/scripts/script-notes";

const when = (at: string) => new Date(at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

export interface BoardNotesProps {
  storyboardId: string;
  /** Absent: the live draft. */
  versionId?: string;
  /** The frame the panel is on: its notes, and new ones hang on it. Null: the whole board. */
  frameId: string | null;
  mayWrite: boolean;
  /** `comment_client` of the version. */
  mayChoose?: boolean;
  /** For a list of the whole board: what to call the frame a note is on. */
  frameName?: (frameId: string) => string | undefined;
  kept?: Kept;
}

export function BoardNotes({ storyboardId, versionId, frameId, mayWrite, mayChoose = false, frameName, kept }: BoardNotesProps) {
  const { push } = useToast();
  const client = useQueryClient();
  const key = ["storyboard", storyboardId, "notes", versionId ?? "draft"];
  const list = useQuery({
    queryKey: key,
    queryFn: async () =>
      (
        await fetchAll(
          (page) => (versionId ? boardApi.versionNotes(versionId, page) : boardApi.draftNotes(storyboardId, page)),
          (page) => page.comments,
          Number.POSITIVE_INFINITY,
        )
      ).items,
  });
  const [body, setBody] = useKept(kept, `note:${versionId ?? "draft"}:${frameId ?? "board"}`, "");
  const [replyTo, setReplyTo] = React.useState<string | null>(null);
  const [forClient, setForClient] = React.useState(false);
  const [sending, setSending] = React.useState(false);
  const refresh = () => client.invalidateQueries({ queryKey: key });

  if (list.error) return <ErrorState flat message={errorCopy(list.error, "Could not load the comments.")} onRetry={() => void list.refetch()} />;
  if (!list.data) return <SkeletonRows />;
  const roots = list.data.filter((note) => !note.parentId && (frameId === null || note.frameId === frameId));
  const threaded = roots.flatMap((root) => [root, ...list.data.filter((note) => note.parentId === root.id)]);
  const parent = list.data.find((note) => note.id === replyTo);
  const toClient = parent ? parent.visibility === "client" : forClient;

  const post = async (event: React.FormEvent) => {
    event.preventDefault();
    const text = body.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      const where = parent ? { parentId: parent.id } : { frameId };
      if (versionId) await boardApi.addVersionNote(versionId, { body: text, ...where, ...(mayChoose && !parent ? { visibility: forClient ? "client" : "internal" } : {}) });
      else await boardApi.addDraftNote(storyboardId, { body: text, ...where });
      setBody("");
      setReplyTo(null);
      setForClient(false);
      await refresh();
    } catch (error) {
      push({ message: errorCopy(error, "The comment could not be posted."), tone: "urgent" });
    }
    setSending(false);
  };

  return (
    <div className="flex flex-col gap-3">
      {versionId ? null : <p className="text-body-sm text-fg-muted">Notes on the draft are for the team only.</p>}
      {mayWrite ? (
        <form className="flex flex-col gap-2" onSubmit={post}>
          {parent ? (
            <p className="flex items-center justify-between gap-2 text-caption text-fg-muted">
              {`Replying to ${parent.authorDisplayName}`}
              <Button flat size="sm" variant="ghost" onClick={() => setReplyTo(null)}>
                Cancel reply
              </Button>
            </p>
          ) : null}
          <Textarea aria-label={frameId ? "Comment on this frame" : "Comment on the board"} rows={2} maxLength={2000} value={body} onChange={(event) => setBody(event.target.value)} />
          <div className="flex flex-wrap items-center justify-between gap-2">
            {versionId && mayChoose && !parent ? (
              <label className="flex min-h-11 items-center gap-2 text-body-sm text-fg-primary">
                <Checkbox checked={forClient} onCheckedChange={(next) => setForClient(next === true)} />
                Client can see
              </label>
            ) : (
              <span />
            )}
            <Button flat size="sm" type="submit" loading={sending} inert={!body.trim()}>
              {toClient ? "Post to client" : "Post"}
            </Button>
          </div>
          {toClient ? <p className="text-body-sm text-status-attention-fg">{CLIENT_WARNING}</p> : null}
        </form>
      ) : null}
      {threaded.length === 0 ? <p className="text-body-sm text-fg-muted">No comments yet.</p> : null}
      <ul className="flex flex-col divide-y divide-subtle">
        {threaded.map((note) => (
          <li key={note.id} className={note.parentId ? "py-3 pl-4" : "py-3"}>
            <p className="text-caption text-fg-muted">
              <span className="text-fg-primary">{note.authorDisplayName}</span>
              {frameId === null && note.frameId && !note.parentId ? ` · ${frameName?.(note.frameId) ?? "On a frame"}` : null}
              {` · ${when(note.createdAt)}`}
              {versionId ? (note.visibility === "client" ? " · Client can see" : " · Team only") : null}
              {note.resolvedAt ? " · Resolved" : null}
            </p>
            <p className="whitespace-pre-wrap break-words text-body-sm text-fg-primary">{note.body}</p>
            <div className="flex gap-1 empty:hidden">
              {mayWrite && !note.parentId ? (
                <Button flat size="sm" variant="ghost" onClick={() => setReplyTo(note.id)}>
                  Reply
                </Button>
              ) : null}
              {note._perm?.actions.includes("resolve") && !note.parentId ? (
                <Button
                  flat
                  size="sm"
                  variant="ghost"
                  onClick={async () => {
                    try {
                      await api.setCommentResolved(note.id, !note.resolvedAt);
                      await refresh();
                    } catch (error) {
                      push({ message: errorCopy(error, "It could not be changed."), tone: "urgent" });
                    }
                  }}
                >
                  {note.resolvedAt ? "Reopen" : "Resolve"}
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
