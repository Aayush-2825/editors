"use client";

/** A published version as a client or guest reads it: the frames, and the comments on each. */
import * as React from "react";
import { Button } from "@/components/ui/button";
import { StatusLabel } from "@/components/ui/status-label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { errorCopy } from "@/lib/reason-copy";
import { CLIENT_REVIEW_STATUS } from "@/lib/review-status";
import { secondsText } from "@/lib/storyboard-frames";
import type { OutsideBoardComment, OutsideBoardVersion } from "@/lib/storyboard-wire";
import { FramePicture } from "./frame-picture";

export interface OutsideBoardProps {
  version: OutsideBoardVersion;
  comments: readonly OutsideBoardComment[];
  /** Why there is no box to write in, when there is something to say about it. */
  commentReason?: string;
  canComment: boolean;
  /** For a guest without a name yet: what asks for one, in place of the box. */
  beforeCommenting?: React.ReactNode;
  onPost: (body: string, frameId: string | null) => Promise<unknown>;
  /** Approve and Request changes. */
  actions?: React.ReactNode;
  /** The PDF, where this reader may take it. */
  download?: React.ReactNode;
}

export function OutsideBoard({ version, comments, canComment, commentReason, beforeCommenting, onPost, actions, download }: OutsideBoardProps) {
  const composer = (frameId: string | null, label: string) => (canComment && !beforeCommenting ? <Composer label={label} onPost={(body) => onPost(body, frameId)} /> : null);
  return (
    <div className="flex flex-col gap-6 text-body">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="break-words text-h1 text-fg-strong">{version.title}</h1>
          <div className="flex flex-wrap items-center gap-3 text-fg-secondary">
            <span>{`v${version.versionNumber}`}</span>
            <StatusLabel status={CLIENT_REVIEW_STATUS[version.reviewStatus].tone} label={CLIENT_REVIEW_STATUS[version.reviewStatus].label} />
          </div>
        </div>
        <div className="flex flex-wrap gap-2 empty:hidden">{actions}</div>
      </header>
      {version.openRequest?.message ? <p className="max-w-prose whitespace-pre-wrap text-fg-primary">{version.openRequest.message}</p> : null}
      {download}
      {beforeCommenting}
      {commentReason ? <p className="text-fg-muted">{commentReason}</p> : null}
      {version.frames.length === 0 ? <p className="text-fg-muted">There is nothing to read here.</p> : null}
      <ol aria-label="Frames" className="flex flex-col gap-8">
        {version.frames.map((frame, at) => (
          <li key={frame.id} className="grid gap-3 border-t border-subtle pt-6 md:grid-cols-3">
            <div className="flex min-w-0 flex-col gap-2 md:col-span-2">
              <FramePicture image={frame.image} ratio={version.aspectRatio} alt={frame.caption || `Frame ${at + 1}`} large eager />
              <p className="flex justify-between gap-2 text-fg-muted">
                <span>{frame.shotNumber ? `Shot ${frame.shotNumber}` : `Frame ${at + 1}`}</span>
                <span>{secondsText(frame.durationMs)}</span>
              </p>
              {frame.caption ? <p className="whitespace-pre-wrap break-words text-fg-primary">{frame.caption}</p> : null}
            </div>
            <div className="flex min-w-0 flex-col gap-2">
              <Said comments={comments} frameId={frame.id} />
              {composer(frame.id, `Comment on frame ${at + 1}`)}
            </div>
          </li>
        ))}
      </ol>
      <section aria-label="Comments on the storyboard" className="flex max-w-2xl flex-col gap-2 border-t border-subtle pt-6">
        <h2 className="text-section text-fg-strong">About the whole storyboard</h2>
        <Said comments={comments} frameId={null} />
        {composer(null, "Comment on the storyboard")}
      </section>
    </div>
  );
}

function Said({ comments, frameId }: { comments: readonly OutsideBoardComment[]; frameId: string | null }) {
  const roots = comments.filter((note) => !note.parentId && note.frameId === frameId);
  if (roots.length === 0) return null;
  return (
    <ul className="flex flex-col divide-y divide-subtle">
      {roots
        .flatMap((root) => [root, ...comments.filter((note) => note.parentId === root.id)])
        .map((note) => (
          <li key={note.id} className={note.parentId ? "py-2 pl-4" : "py-2"}>
            <p className="text-caption text-fg-muted">{`${note.author.name ?? "Reviewer"} · ${new Date(note.createdAt).toLocaleDateString([], { dateStyle: "medium" })}`}</p>
            <p className="whitespace-pre-wrap break-words text-fg-primary">{note.plainText}</p>
          </li>
        ))}
    </ul>
  );
}

function Composer({ label, onPost }: { label: string; onPost: (body: string) => Promise<unknown> }) {
  const { push } = useToast();
  const [body, setBody] = React.useState("");
  const [sending, setSending] = React.useState(false);
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={async (event) => {
        event.preventDefault();
        const text = body.trim();
        if (!text || sending) return;
        setSending(true);
        try {
          await onPost(text);
          setBody("");
        } catch (error) {
          push({ message: errorCopy(error, "The comment could not be posted."), tone: "urgent" });
        }
        setSending(false);
      }}
    >
      <Textarea aria-label={label} rows={2} maxLength={2000} value={body} onChange={(event) => setBody(event.target.value)} />
      <Button flat type="submit" loading={sending} inert={!body.trim()} className="min-h-11 self-end">
        Post
      </Button>
    </form>
  );
}
