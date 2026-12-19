"use client";

/**
 * The review screen every audience shares: stage, transport and timeline beside
 * the comments (from 1024px) or above them. One clock drives all of it.
 */
import * as React from "react";
import { PanelRightCloseIcon, PanelRightOpenIcon } from "lucide-react";
import { formatFrameTimecode } from "@repo/shared";
import { Button } from "@/components/ui/button";
import {
  CommentComposer,
  type CommentAudienceChoice,
  type CommentDraft,
} from "@/components/ui/comment-composer";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@repo/ui";
import { errorCopy } from "@/lib/reason-copy";
import { CommentsPanel, type NoteFilter } from "./comments-panel";
import type { ReviewNote } from "./notes";
import { ReviewPlayer } from "./review-player";
import { Timeline } from "./timeline";
import { TransportBar } from "./transport-bar";
import { useFrameClock } from "./use-frame-clock";
import { usePlayerKeys } from "./use-player-keys";

/**
 * The audience last chosen, and for which deliverable. Another version of it is
 * another page, so the choice is kept here; any other deliverable starts at Team.
 */
let remembered: { deliverableId: string; audience: CommentAudienceChoice } | null = null;

export interface ReviewTab {
  value: string;
  label: string;
  content: React.ReactNode;
}

export interface ReviewSurfaceProps {
  src: string;
  version: {
    id: string;
    fpsNum: number | null;
    fpsDen: number | null;
    durationFrames: number | null;
    transcodeStatus: string;
  };
  /** The composer, and so the chosen audience, lasts as long as this does. */
  deliverableId: string;
  viewer: "staff" | "external";
  canChooseAudience: boolean;
  canComment: boolean;
  /** Commenting is the viewer's to do, but not right now. */
  commentDisabledReason?: string;
  notes: ReviewNote[];
  onPost: (draft: CommentDraft) => Promise<void>;
  onResolve: (note: ReviewNote, resolved: boolean) => Promise<void>;
  /** A share link's presentation mode: the video alone. */
  presentation?: boolean;
  /** Tabs beside Comments. */
  tabs?: { value: string; onChange: (value: string) => void; items: ReviewTab[] };
  /** The frame and note to open on. */
  initialFrame?: number | null;
  initialNoteId?: string | null;
  /** Where the player came to rest, once it has moved. */
  onPausedFrame?: (frame: number) => void;
  onSelectNote?: (noteId: string) => void;
}

export function ReviewSurface({
  src,
  version,
  deliverableId,
  viewer,
  canChooseAudience,
  canComment,
  commentDisabledReason,
  notes,
  onPost,
  onResolve,
  presentation = false,
  tabs,
  initialFrame,
  initialNoteId,
  onPausedFrame,
  onSelectNote,
}: ReviewSurfaceProps) {
  const [video, setVideo] = React.useState<HTMLVideoElement | null>(null);
  const { fpsNum, fpsDen } = version;
  // No rounded rate to fall back on: without the real one there are no frames.
  const rate = React.useMemo(
    () => (fpsNum && fpsDen ? { num: fpsNum, den: fpsDen } : null),
    [fpsNum, fpsDen],
  );
  const ready = rate !== null && version.transcodeStatus === "ready";
  const clock = useFrameClock({ video, rate, durationFrames: version.durationFrames, sourceKey: version.id });
  const timecode = (frame: number) => (rate ? formatFrameTimecode(frame, rate) : "--:--:--:--");
  const lastFrame = Math.max(0, (version.durationFrames ?? 1) - 1);

  const [selectedId, setSelectedId] = React.useState<string | null>(initialNoteId ?? null);
  const [filter, setFilter] = React.useState<NoteFilter>("all");
  const [replyTo, setReplyTo] = React.useState<ReviewNote | null>(null);
  const [panelOpen, setPanelOpen] = React.useState(true);
  const composer = React.useRef<HTMLTextAreaElement>(null);

  // Remembering another deliverable forgets the one before it.
  React.useEffect(() => {
    if (remembered?.deliverableId !== deliverableId) remembered = { deliverableId, audience: "internal" };
  }, [deliverableId]);

  const startFrame = React.useRef(initialFrame);
  const seek = clock.seekToFrame;
  React.useEffect(() => {
    if (!ready || startFrame.current === null || startFrame.current === undefined) return;
    seek(startFrame.current);
    startFrame.current = null;
  }, [ready, seek]);

  const reported = React.useRef(0);
  React.useEffect(() => {
    if (clock.playing || clock.frame === reported.current) return;
    reported.current = clock.frame;
    onPausedFrame?.(clock.frame);
  }, [clock.playing, clock.frame, onPausedFrame]);

  const showComments = () => {
    setPanelOpen(true);
    tabs?.onChange("comments");
  };

  const open = (note: ReviewNote) => {
    if (note.frame !== null) clock.seekToFrame(note.frame);
    setSelectedId(note.id);
    setFilter("all");
    showComments();
    onSelectNote?.(note.id);
  };

  const run = async (request: () => Promise<void>) => {
    try {
      await request();
      return true;
    } catch (error) {
      toast.error(errorCopy(error));
      return false;
    }
  };

  const composes = ready && (canComment || commentDisabledReason !== undefined) && !presentation;
  usePlayerKeys({
    toggle: clock.togglePlay,
    step: clock.step,
    seekBy: clock.seekBy,
    shuttle: clock.shuttle,
    stop: clock.stop,
    compose: () => {
      showComments();
      // The composer is hidden until the tab has changed.
      if (composer.current?.closest("[hidden]")) setTimeout(() => composer.current?.focus());
      else composer.current?.focus();
    },
  });

  return (
    <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        {ready ? (
          <>
            <ReviewPlayer src={src} onVideo={setVideo} onToggle={clock.togglePlay} />
            <div className="flex flex-col gap-2 rounded-well bg-surface p-3">
              <Timeline
                frame={clock.frame}
                lastFrame={lastFrame}
                notes={presentation ? [] : notes}
                timecode={timecode}
                onSeek={clock.seekToFrame}
                onOpenNote={open}
              />
              <TransportBar
                playing={clock.playing}
                timecode={timecode(clock.frame)}
                duration={timecode(version.durationFrames ?? 0)}
                onToggle={clock.togglePlay}
                onStep={clock.step}
              />
            </div>
          </>
        ) : (
          <div
            role="status"
            className="flex aspect-video w-full items-center justify-center rounded-well bg-media-stage text-body text-fg-secondary"
          >
            {version.transcodeStatus === "failed"
              ? "This preview could not be processed."
              : "Processing. The preview will be ready shortly."}
          </div>
        )}
      </div>

      {presentation ? null : panelOpen ? (
        <aside aria-label="Comments" className="flex w-full flex-col gap-3 rounded-bento bg-surface p-3 lg:w-85 xl:w-panel">
          <div className="flex items-center justify-between gap-2">
            {tabs ? (
              <Tabs value={tabs.value} onValueChange={tabs.onChange}>
                <TabsList>
                  <TabsTrigger value="comments">Comments</TabsTrigger>
                  {tabs.items.map((item) => (
                    <TabsTrigger key={item.value} value={item.value}>
                      {item.label}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
            ) : (
              <h2 className="text-h3 text-fg-strong">Comments</h2>
            )}
            <Button
              variant="ghost"
              size="icon"
              className="max-lg:hidden"
              aria-label="Collapse Comments"
              onClick={() => setPanelOpen(false)}
            >
              <PanelRightCloseIcon aria-hidden="true" className="size-4" />
            </Button>
          </div>
          {tabs?.items.map((item) => (item.value === tabs.value ? <div key={item.value}>{item.content}</div> : null))}
          {/* Hidden rather than removed, so a half-written note survives a tab change. */}
          <div className="flex flex-col gap-3" hidden={tabs !== undefined && tabs.value !== "comments"}>
          {composes ? (
            <CommentComposer
              key={deliverableId}
              initialAudience={remembered?.deliverableId === deliverableId ? remembered.audience : "internal"}
              onAudienceChange={(audience) => {
                remembered = { deliverableId, audience };
              }}
              textareaRef={composer}
              frame={Math.min(clock.frame, lastFrame)}
              timecode={timecode}
              canChooseAudience={canChooseAudience}
              replyTo={replyTo}
              onCancelReply={() => setReplyTo(null)}
              onFocus={clock.pause}
              disabledReason={canComment ? undefined : commentDisabledReason}
              onPost={async (draft) => {
                const saved = await run(() => onPost(draft));
                if (saved) setReplyTo(null);
                return saved;
              }}
            />
          ) : null}
          <CommentsPanel
            notes={notes}
            staff={viewer === "staff"}
            selectedId={selectedId}
            filter={filter}
            onFilter={setFilter}
            timecode={timecode}
            onOpen={open}
            onReply={
              canComment
                ? (note) => {
                    setReplyTo(note);
                    composer.current?.focus();
                  }
                : undefined
            }
            onResolve={async (note, resolved) => {
              await run(() => onResolve(note, resolved));
            }}
          />
          </div>
        </aside>
      ) : (
        <Button variant="secondary" size="icon" aria-label="Open Comments" onClick={() => setPanelOpen(true)}>
          <PanelRightOpenIcon aria-hidden="true" className="size-4" />
        </Button>
      )}
    </div>
  );
}
