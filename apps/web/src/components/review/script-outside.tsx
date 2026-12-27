"use client";

/**
 * A published version as a client or a guest reads it. It is given everything it shows:
 * it asks nothing of the studio, so that nothing of the studio can come with it.
 */
import * as React from "react";
import { eachScriptBlock, scriptBlockText, type ScriptBlock } from "@repo/shared";
import { Button } from "@/components/ui/button";
import { StatusLabel } from "@/components/ui/status-label";
import type { StatusName } from "@/components/ui/status";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import type { OutsideScriptVersion, VersionNote } from "@/lib/script-wire";
import { useCopy } from "@/lib/use-copy";
import { ScriptBlocks } from "./script-document";

export const OUTSIDE_SCRIPT_STATUS: Record<OutsideScriptVersion["reviewStatus"], { label: string; status: StatusName }> = {
  awaiting_client_review: { label: "Waiting for review", status: "attention" },
  changes_requested: { label: "Changes requested", status: "urgent" },
  approved: { label: "Approved", status: "success" },
  superseded: { label: "Replaced by a newer version", status: "neutral" },
};

export interface OutsideVideo {
  name: string;
  versionNumber: number | null;
  posterUrl?: string | null;
  href?: string;
}

const SELECT = "min-h-control-flat w-full rounded-control border border-control bg-inset px-2 text-base sm:text-body-sm pointer-coarse:min-h-11";

/** By its words; a section by its heading. Nothing else a block holds names it. */
const labelOf = (block: ScriptBlock) =>
  (scriptBlockText(block).trim() || (block.type === "scriptSection" ? String(block.props.title ?? "").trim() : "")).slice(0, 60);

function VideoCard({ video }: { video: OutsideVideo | undefined }) {
  if (!video) return <p className="py-2 text-body-sm text-fg-muted">Not available</p>;
  return (
    <div className="flex items-center gap-3 py-2">
      {video.posterUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- a signed address that changes
        <img src={video.posterUrl} alt="" className="h-12 w-20 rounded-control object-cover" />
      ) : null}
      <p className="min-w-0 flex-1 truncate text-body-sm text-fg-primary">
        {video.name}
        {video.versionNumber ? ` · v${video.versionNumber}` : null}
      </p>
      {video.href ? (
        <a href={video.href} className="inline-flex min-h-11 items-center text-body-sm text-fg-strong underline">
          Watch
        </a>
      ) : null}
    </div>
  );
}

export function OutsideScript({
  version,
  videoOf,
  notes,
  canComment,
  commentReason,
  onPost,
  actions,
  request,
  beforeCommenting,
}: {
  version: OutsideScriptVersion;
  videoOf: (deliverableId: string, versionId: string) => OutsideVideo | undefined;
  notes: readonly VersionNote[];
  canComment: boolean;
  /** Why there is no composer, where that is worth saying. */
  commentReason?: string;
  onPost: (body: string, blockId: string | null) => Promise<unknown>;
  /** The decision, when one may be taken. */
  actions?: React.ReactNode;
  request?: React.ReactNode;
  beforeCommenting?: React.ReactNode;
}) {
  const { errorCopy } = useCopy();
  const { push } = useToast();
  const [body, setBody] = React.useState("");
  const [blockId, setBlockId] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const blocks = [...eachScriptBlock(version.content)];
  const about = (id: string | null) => {
    const block = blocks.find((row) => row.id === id);
    return block ? labelOf(block) : null;
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-h2 text-fg-strong">{version.title}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-3 text-body-sm text-fg-secondary">
            <span>{`v${version.versionNumber}`}</span>
            <StatusLabel {...OUTSIDE_SCRIPT_STATUS[version.reviewStatus]} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      </div>
      {request}
      <article aria-label="Script" className="max-w-3xl">
        <ScriptBlocks
          blocks={version.content}
          renderCard={(block) =>
            block.type === "videoEmbed" ? <VideoCard video={videoOf(String(block.props.deliverableId ?? ""), String(block.props.versionId ?? ""))} /> : null
          }
        />
      </article>
      <section aria-label="Comments" className="flex max-w-3xl flex-col gap-3 border-t border-subtle pt-4">
        <h2 className="text-section text-fg-strong">Comments</h2>
        {notes.length === 0 ? <p className="text-body-sm text-fg-muted">No comments yet.</p> : null}
        <ul className="flex flex-col divide-y divide-subtle">
          {notes.map((note) => (
            <li key={note.id} className={note.parentId ? "py-3 pl-4" : "py-3"}>
              <p className="text-caption text-fg-muted">{[note.author, about(note.blockId), note.resolved ? "Resolved" : null].filter(Boolean).join(" · ")}</p>
              <p className="whitespace-pre-wrap text-body-sm text-fg-primary">{note.body}</p>
            </li>
          ))}
        </ul>
        {beforeCommenting}
        {commentReason ? <p className="text-body-sm text-fg-muted">{commentReason}</p> : null}
        {canComment && !beforeCommenting ? (
          <form
            className="flex flex-col gap-2"
            onSubmit={async (event) => {
              event.preventDefault();
              if (!body.trim() || sending) return;
              setSending(true);
              try {
                await onPost(body.trim(), blockId || null);
                setBody("");
              } catch (error) {
                push({ message: errorCopy(error, "The comment could not be posted."), tone: "urgent" });
              }
              setSending(false);
            }}
          >
            <select aria-label="Part of the script" className={SELECT} value={blockId} onChange={(event) => setBlockId(event.target.value)}>
              <option value="">Whole script</option>
              {blocks.filter(labelOf).map((block) => (
                <option key={block.id} value={block.id}>
                  {labelOf(block)}
                </option>
              ))}
            </select>
            <Textarea aria-label="Your comment" rows={3} maxLength={2000} value={body} onChange={(event) => setBody(event.target.value)} />
            <Button flat type="submit" loading={sending} inert={!body.trim()} className="self-end">
              Post
            </Button>
          </form>
        ) : null}
      </section>
    </div>
  );
}
