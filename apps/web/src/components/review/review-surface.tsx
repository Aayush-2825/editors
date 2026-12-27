"use client";

/**
 * The review screen every audience shares: stage, transport and the decision bar beside
 * one scrolling panel (from 1024px) or above it. One clock drives all of it.
 */
import * as React from "react";
import { PanelRightCloseIcon, PanelRightOpenIcon } from "lucide-react";
import { formatFrameTimecode } from "@repo/shared";
import { PLAYER_ARROWS, PLAYER_SHORTCUTS, ShortcutsButton } from "@/components/shell/shortcuts-button";
import { IconButton } from "@/components/ui/icon-button";
import { Section } from "@/components/ui/section";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { ICON_STROKE } from "@/lib/icon-stroke";
import {
  CommentComposer,
  type CommentDraft,
} from "@/components/ui/comment-composer";
import { ApiClientError } from "@/lib/api-client";
import { MENTION_REFUSED, type MentionSubject } from "@/lib/mentions";
import { useCopy } from "@/lib/use-copy";
import { keepAudienceOnlyFor, recallAudience, rememberAudience } from "@/lib/review-audience";
import type { CaptionTrack } from "./captions";
import { CommentsPanel, type NoteFilter } from "./comments-panel";
import type { ReviewNote } from "./notes";
import { ReviewPlayer } from "./review-player";
import { Timeline } from "./timeline";
import { TransportBar } from "./transport-bar";
import { useFrameClock } from "./use-frame-clock";
import { useCaptions, useFullscreen, useMuted } from "./use-player-controls";
import { usePlayerKeys } from "./use-player-keys";

export interface ReviewSection {
  title: string;
  content: React.ReactNode;
}

export interface ReviewSurfaceProps {
  src: string;
  /** Caption files beside the video. The API has none yet; those of a playlist are found without it. */
  captions?: readonly CaptionTrack[];
  version: {
    id: string;
    fpsNum: number | null;
    fpsDen: number | null;
    durationFrames: number | null;
    transcodeStatus: string;
  };
  /** The composer, and so the chosen audience, lasts as long as this does. */
  deliverableId: string;
  /** Who is signed in, and where. Without it no audience is remembered. */
  audienceScope?: string;
  viewer: "staff" | "external";
  canChooseAudience: boolean;
  canComment: boolean;
  /** Commenting is the viewer's to do, but not right now. */
  commentDisabledReason?: string;
  /** In the composer's place, for someone who can write once they have done something else. */
  beforeCommenting?: React.ReactNode;
  notes: ReviewNote[];
  onPost: (draft: CommentDraft) => Promise<void>;
  /** Whom a note may name. Left out for a guest, who names nobody. */
  mentionIn?: MentionSubject;
  onResolve: (note: ReviewNote, resolved: boolean) => Promise<void>;
  /** A share link's presentation mode: the video alone. */
  presentation?: boolean;
  /** Under the player: the `ReviewBar`, and what goes with it. */
  bar?: React.ReactNode;
  /** After Comments in the same scroll. */
  sections?: ReviewSection[];
  /** The frame and note to open on. */
  initialFrame?: number | null;
  initialNoteId?: string | null;
  /** Where the player came to rest, once it has moved. */
  onPausedFrame?: (frame: number) => void;
  onSelectNote?: (noteId: string) => void;
}

export function ReviewSurface({
  src,
  captions: captionTracks,
  version,
  deliverableId,
  audienceScope,
  viewer,
  canChooseAudience,
  canComment,
  commentDisabledReason,
  beforeCommenting,
  notes,
  onPost,
  mentionIn,
  onResolve,
  presentation = false,
  bar,
  sections,
  initialFrame,
  initialNoteId,
  onPausedFrame,
  onSelectNote,
}: ReviewSurfaceProps) {
  const { push } = useToast();
  const { errorCopy } = useCopy();
  const [video, setVideo] = React.useState<HTMLVideoElement | null>(null);
  const { fpsNum, fpsDen } = version;
  // No rounded rate to fall back on: without the real one there are no frames.
  const rate = React.useMemo(
    () => (fpsNum && fpsDen ? { num: fpsNum, den: fpsDen } : null),
    [fpsNum, fpsDen],
  );
  const ready = rate !== null && version.transcodeStatus === "ready";
  const clock = useFrameClock({ video, rate, durationFrames: version.durationFrames, sourceKey: version.id });
  const player = React.useRef<HTMLDivElement>(null);
  const { isMuted, toggleMuted } = useMuted(video);
  const { captions, toggleCaptions } = useCaptions(video);
  const { isFull, toggleFullscreen, leaveFullscreen } = useFullscreen(player, video);
  const timecode = (frame: number) => (rate ? formatFrameTimecode(frame, rate) : "--:--:--:--");
  const lastFrame = Math.max(0, (version.durationFrames ?? 1) - 1);

  const [selectedId, setSelectedId] = React.useState<string | null>(initialNoteId ?? null);
  const [filter, setFilter] = React.useState<NoteFilter>("all");
  const [replyTo, setReplyTo] = React.useState<ReviewNote | null>(null);
  const [panelOpen, setPanelOpen] = React.useState(true);
  const composer = React.useRef<HTMLTextAreaElement>(null);
  const panelToggle = React.useRef<HTMLButtonElement>(null);
  const panelId = React.useId();
  const isToggled = React.useRef(false);
  // The button that was pressed goes away with the press; its counterpart takes the focus.
  const togglePanel = (next: boolean) => {
    isToggled.current = true;
    setPanelOpen(next);
  };
  React.useEffect(() => {
    if (isToggled.current) panelToggle.current?.focus();
    isToggled.current = false;
  }, [panelOpen]);

  React.useEffect(() => keepAudienceOnlyFor(audienceScope, deliverableId), [audienceScope, deliverableId]);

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

  const open = (note: ReviewNote) => {
    if (note.frame !== null) clock.seekToFrame(note.frame);
    setSelectedId(note.id);
    setFilter("all");
    setPanelOpen(true);
    onSelectNote?.(note.id);
  };

  const run = async (request: () => Promise<void>) => {
    try {
      await request();
      return true;
    } catch (error) {
      push({ message: errorCopy(error), tone: "urgent" });
      return false;
    }
  };

  const composes = ready && (canComment || commentDisabledReason !== undefined) && !presentation;
  const asksFirst = ready && !presentation && !composes && Boolean(beforeCommenting);
  usePlayerKeys({
    toggle: clock.togglePlay,
    step: clock.step,
    seekBy: clock.seekBy,
    shuttle: clock.shuttle,
    stop: clock.stop,
    compose: () => {
      setPanelOpen(true);
      // Nothing in a closed panel can take focus until it has opened, and nothing outside the full screen.
      if (isFull) void leaveFullscreen().then(() => composer.current?.focus());
      else if (panelOpen) composer.current?.focus();
      else setTimeout(() => composer.current?.focus());
    },
  });

  const threads = notes.filter((note) => note.parentId === null).length;
  return (
    <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
      <div className="flex min-w-0 flex-1 flex-col">
        {ready ? (
          <div ref={player} className="review-player">
            <ReviewPlayer src={src} captions={captionTracks} onVideo={setVideo} onToggle={clock.togglePlay} />
            <div className="flex flex-col">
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
                muted={isMuted}
                onToggleMuted={toggleMuted}
                captions={captions}
                onToggleCaptions={toggleCaptions}
                fullscreen={isFull}
                onToggleFullscreen={toggleFullscreen}
                // A dialog would open behind the full screen.
                trailing={isFull ? null : <ShortcutsButton shortcuts={PLAYER_SHORTCUTS} always={PLAYER_ARROWS} />}
              />
            </div>
          </div>
        ) : (
          <div
            role="status"
            className="review-stage flex items-center justify-center bg-media-stage text-body text-fg-secondary"
          >
            {version.transcodeStatus === "failed"
              ? "This preview could not be processed."
              : "Processing. The preview will be ready shortly."}
          </div>
        )}
        {bar}
      </div>

      {presentation ? null : (
        <>
          {panelOpen ? null : (
            <IconButton
              ref={panelToggle}
              label="Open the panel"
              aria-expanded={false}
              aria-controls={panelId}
              icon={<PanelRightOpenIcon strokeWidth={ICON_STROKE} />}
              onClick={() => togglePanel(true)}
            />
          )}
          {/* Hidden rather than removed, so a half-written note survives closing it. */}
          <aside
            id={panelId}
            aria-label={sections ? "Comments, details and versions" : "Comments"}
            hidden={!panelOpen}
            className="review-panel flex w-full flex-col lg:w-85 lg:border-l lg:border-subtle xl:w-panel"
          >
            <div data-scroll className="lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:px-4 lg:pb-4">
              <Section
                title="Comments"
                count={threads}
                trailing={
                  <span className="max-lg:hidden">
                    <IconButton
                      ref={panelOpen ? panelToggle : undefined}
                      label="Close the panel"
                      aria-expanded
                      aria-controls={panelId}
                      icon={<PanelRightCloseIcon strokeWidth={ICON_STROKE} />}
                      onClick={() => togglePanel(false)}
                    />
                  </span>
                }
              >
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
              </Section>
              {sections?.map(({ title, content }) => (
                <Section key={title} title={title} divided>
                  {content}
                </Section>
              ))}
            </div>
            {composes || asksFirst ? (
              // Always in reach: under the list beside the player, over it on a phone.
              <div
                data-bottom-composer=""
                className={cn(
                  "bg-canvas pb-3 max-lg:sticky max-lg:z-10 lg:px-4",
                  // The staff app has its tab bar there.
                  viewer === "staff" ? "max-lg:bottom-14" : "max-lg:bottom-0",
                )}
              >
                {asksFirst ? (
                  beforeCommenting
                ) : (
                  <CommentComposer
                    key={`${audienceScope}:${deliverableId}`}
                    initialAudience={recallAudience(audienceScope, deliverableId)}
                    onAudienceChange={(audience) => rememberAudience(audienceScope, deliverableId, audience)}
                    textareaRef={composer}
                    frame={Math.min(clock.frame, lastFrame)}
                    timecode={timecode}
                    canChooseAudience={canChooseAudience}
                    replyTo={replyTo}
                    onCancelReply={() => setReplyTo(null)}
                    onFocus={clock.pause}
                    disabledReason={canComment ? undefined : commentDisabledReason}
                    mentionIn={mentionIn}
                    onPost={async (draft) => {
                      try {
                        await onPost(draft);
                      } catch (error) {
                        // Said under the words that name them, where it can be put right.
                        if (error instanceof ApiClientError && error.code === MENTION_REFUSED) return errorCopy(error);
                        push({ message: errorCopy(error), tone: "urgent" });
                        return false;
                      }
                      setReplyTo(null);
                      return true;
                    }}
                  />
                )}
              </div>
            ) : null}
          </aside>
        </>
      )}
    </div>
  );
}
