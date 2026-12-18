"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import Hls from "hls.js";
import {
  CheckCircle2Icon,
  DownloadIcon,
  MessageSquareIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  Share2Icon,
  SkipBackIcon,
  SkipForwardIcon,
} from "lucide-react";
import {
  formatTimecodeMs,
  type CommentVisibility,
  type NormalizedAnnotationElement,
} from "@repo/shared";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toast,
} from "@repo/ui";
import type {
  VideoAnnotationRow,
  OpenReviewRequest,
  VideoCommentRow,
  VideoVersionRow,
} from "@/lib/api-client";

const LazyExcalidrawOverlay = dynamic(
  () =>
    import("@/components/video/excalidraw-overlay").then(
      (mod) => mod.ExcalidrawOverlay,
    ),
  { ssr: false },
);

const EMPTY_ELEMENTS: NormalizedAnnotationElement[] = [];

export interface VideoReviewPlayerProps {
  title: string;
  hlsMasterUrl: string;
  posterUrl?: string | null;
  version: Pick<
    VideoVersionRow,
    "id" | "versionNumber" | "fps" | "width" | "height" | "durationMs" | "transcodeStatus" | "isClientVisible"
  >;
  versions?: Array<Pick<VideoVersionRow, "id" | "versionNumber">>;
  comments: VideoCommentRow[];
  annotations: VideoAnnotationRow[];
  /** The open review request, for staff; clients and guests pass `null`. */
  openRequest: OpenReviewRequest | null;
  canComment?: boolean;
  canApprove?: boolean;
  canDownload?: boolean;
  isPresentationMode?: boolean;
  canToggleVisibility?: boolean;
  canChooseVisibility?: boolean;
  /** PM and owner only (D9): everyone else on staff posts top-level notes internally. */
  canShareWithClient?: boolean;
  onSelectVersion?: (versionId: string) => void;
  onDownload?: () => Promise<void>;
  onToggleClientVisible?: (next: boolean) => Promise<void>;
  onCreateShareLink?: (input: {
    passcode?: string;
    canComment: boolean;
    canApprove: boolean;
    canDownload: boolean;
  }) => Promise<string>;
  onPostComment: (input: {
    timestampMs: number;
    frameNumber: number;
    body: string;
    visibility?: CommentVisibility;
    annotation?: {
      aspectRatio: string;
      elements: NormalizedAnnotationElement[];
    };
  }) => Promise<void>;
}

export function VideoReviewPlayer({
  title,
  hlsMasterUrl,
  posterUrl,
  version,
  versions = [],
  comments,
  annotations,
  openRequest,
  canComment = true,
  canApprove = true,
  canDownload = false,
  isPresentationMode = false,
  canToggleVisibility = false,
  canChooseVisibility = false,
  canShareWithClient = false,
  onSelectVersion,
  onDownload,
  onToggleClientVisible,
  onCreateShareLink,
  onPostComment,
}: VideoReviewPlayerProps) {
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const stageRef = React.useRef<HTMLDivElement | null>(null);

  const [playing, setPlaying] = React.useState(false);
  const [currentMs, setCurrentMs] = React.useState(0);
  const [durationMs, setDurationMs] = React.useState(version.durationMs ?? 0);
  const [drawMode, setDrawMode] = React.useState(false);
  const draftElementsRef = React.useRef<NormalizedAnnotationElement[]>([]);
  const [stageSize, setStageSize] = React.useState({ width: 960, height: 540 });

  const [commentBody, setCommentBody] = React.useState("");
  const [commentVisibility, setCommentVisibility] =
    React.useState<CommentVisibility>("internal");
  const [submittingComment, setSubmittingComment] = React.useState(false);

  const [shareOpen, setShareOpen] = React.useState(false);
  const [sharePasscode, setSharePasscode] = React.useState("");
  const [shareUrl, setShareUrl] = React.useState<string | null>(null);

  const fps = version.fps && version.fps > 0 ? version.fps : 24;
  const currentFrame = Math.floor((currentMs / 1000) * fps);

  React.useEffect(() => {
    const video = videoRef.current;
    if (!video || version.transcodeStatus !== "ready") return;

    if (Hls.isSupported()) {
      const hls = new Hls({
        xhrSetup: (xhr, url) => {
          xhr.withCredentials = url.includes("/api/v1/");
        },
      });
      hls.loadSource(hlsMasterUrl);
      hls.attachMedia(video);
      return () => {
        hls.destroy();
      };
    }

    if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = hlsMasterUrl;
    }
    return undefined;
  }, [hlsMasterUrl, version.transcodeStatus]);

  React.useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) {
        setStageSize({ width: rect.width, height: rect.height });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      setDrawMode(false);
      void video.play();
      setPlaying(true);
    } else {
      video.pause();
      setPlaying(false);
    }
  };

  const stepFrames = (delta: number) => {
    const video = videoRef.current;
    if (!video) return;
    video.pause();
    setPlaying(false);
    const nextSec = Math.max(0, video.currentTime + delta / fps);
    video.currentTime = nextSec;
    setCurrentMs(Math.round(nextSec * 1000));
  };

  const seekToMs = (ms: number) => {
    const video = videoRef.current;
    if (!video) return;
    video.pause();
    setPlaying(false);
    video.currentTime = ms / 1000;
    setCurrentMs(ms);
  };

  const activeFrameAnnotations = React.useMemo(() => {
    if (playing) return [];
    const matching = annotations.filter(
      (a) => Math.abs(a.timestampMs - currentMs) <= Math.ceil(1000 / fps),
    );
    return matching.flatMap((a) => a.elements);
  }, [annotations, currentMs, fps, playing]);

  const handleSubmitComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commentBody.trim() || submittingComment) return;
    setSubmittingComment(true);
    try {
      const aspectRatio =
        version.width && version.height
          ? `${version.width}:${version.height}`
          : "16:9";
      const currentDraft = draftElementsRef.current;
      await onPostComment({
        timestampMs: currentMs,
        frameNumber: currentFrame,
        body: commentBody.trim(),
        visibility: canChooseVisibility ? commentVisibility : "client",
        ...(currentDraft.length > 0
          ? {
              annotation: {
                aspectRatio,
                elements: currentDraft,
              },
            }
          : {}),
      });
      setCommentBody("");
      draftElementsRef.current = [];
      setDrawMode(false);
      toast.success("Note added.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not post note.");
    } finally {
      setSubmittingComment(false);
    }
  };

  const handleGenerateShare = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onCreateShareLink) return;
    try {
      const url = await onCreateShareLink({
        passcode: sharePasscode.trim() || undefined,
        canComment: true,
        canApprove: true,
        canDownload: false,
      });
      setShareUrl(url);
      toast.success("Share link created.");
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Could not create share link.",
      );
    }
  };

  const handleDraftElementsChange = React.useCallback(
    (elements: NormalizedAnnotationElement[]) => {
      draftElementsRef.current = elements;
    },
    [],
  );

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      {/* Left 8 cols: Cinema Stage & Transport */}
      <div className="space-y-3 lg:col-span-8">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <h1 className="text-xl font-medium tracking-tight text-foreground">
              {title}
            </h1>
            {versions.length > 0 && onSelectVersion ? (
              <Select value={version.id} onValueChange={onSelectVersion}>
                <SelectTrigger className="h-8 w-24 font-mono text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {versions.map((v) => (
                    <SelectItem key={v.id} value={v.id}>
                      v{v.versionNumber}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <span className="font-mono text-xs text-muted-foreground">
                v{version.versionNumber}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canToggleVisibility && onToggleClientVisible ? (
              <Button
                type="button"
                variant={version.isClientVisible ? "secondary" : "outline"}
                size="sm"
                onClick={() => {
                  void onToggleClientVisible(!version.isClientVisible);
                }}
              >
                {version.isClientVisible ? "Client visible" : "Internal only"}
              </Button>
            ) : null}

            {canDownload && onDownload ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  void onDownload();
                }}
              >
                <DownloadIcon className="size-3.5" />
                Download
              </Button>
            ) : null}

            {onCreateShareLink ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setShareUrl(null);
                  setShareOpen(true);
                }}
              >
                <Share2Icon className="size-3.5" />
                Share
              </Button>
            ) : null}
          </div>
        </div>

        <div
          ref={stageRef}
          className="relative aspect-video w-full overflow-hidden rounded-md border border-border bg-black"
        >
          {version.transcodeStatus === "ready" ? (
            <video
              ref={videoRef}
              poster={posterUrl ?? undefined}
              playsInline
              onTimeUpdate={(e) => {
                setCurrentMs(Math.round(e.currentTarget.currentTime * 1000));
              }}
              onLoadedMetadata={(e) => {
                if (Number.isFinite(e.currentTarget.duration)) {
                  setDurationMs(Math.round(e.currentTarget.duration * 1000));
                }
              }}
              onEnded={() => setPlaying(false)}
              className="size-full object-contain"
            />
          ) : (
            <div className="flex size-full items-center justify-center text-sm text-muted-foreground">
              Preview status: {version.transcodeStatus}
            </div>
          )}

          {drawMode || (!playing && activeFrameAnnotations.length > 0) ? (
            <LazyExcalidrawOverlay
              key={drawMode ? "draw" : `view-${currentMs}`}
              width={stageSize.width}
              height={stageSize.height}
              readOnly={!drawMode}
              initialNormalizedElements={
                drawMode ? EMPTY_ELEMENTS : activeFrameAnnotations
              }
              onElementsChange={drawMode ? handleDraftElementsChange : undefined}
            />
          ) : null}
        </div>

        {/* Transport & Timeline */}
        <div className="space-y-2 rounded-md border border-border bg-card p-3">
          <div className="relative flex items-center">
            <input
              type="range"
              min={0}
              max={Math.max(1000, durationMs)}
              value={Math.min(currentMs, Math.max(1000, durationMs))}
              onChange={(e) => seekToMs(Number(e.target.value))}
              aria-label="Timeline scrub"
              className="h-1.5 w-full cursor-pointer accent-status-urgent"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => stepFrames(-1)}
                aria-label="Previous frame"
              >
                <SkipBackIcon className="size-4" />
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="icon-sm"
                onClick={togglePlay}
                aria-label={playing ? "Pause" : "Play"}
              >
                {playing ? (
                  <PauseIcon className="size-4" />
                ) : (
                  <PlayIcon className="size-4" />
                )}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => stepFrames(1)}
                aria-label="Next frame"
              >
                <SkipForwardIcon className="size-4" />
              </Button>
              <span className="ml-2 font-mono text-xs tabular-nums text-foreground">
                {formatTimecodeMs(currentMs, fps)}
              </span>
              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                / {formatTimecodeMs(durationMs, fps)}
              </span>
            </div>

            <div className="flex items-center gap-2">
              {canComment && !isPresentationMode ? (
                <Button
                  type="button"
                  variant={drawMode ? "default" : "outline"}
                  size="sm"
                  onClick={() => {
                    const video = videoRef.current;
                    if (video && !video.paused) {
                      video.pause();
                      setPlaying(false);
                    }
                    setDrawMode((prev) => !prev);
                  }}
                >
                  <PencilIcon className="size-3.5" />
                  {drawMode ? "Finish sketch" : "Annotate frame"}
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      {/* Right 4 cols: Comments & Approvals (hidden in presentation mode) */}
      {!isPresentationMode ? (
        <aside className="flex flex-col gap-4 lg:col-span-4">
        {canApprove ? (
          <div className="rounded-md border border-border bg-card p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-foreground">
                Review decision
              </span>
              {openRequest ? (
                <span className="text-xs text-muted-foreground">
                  {openRequest.stage === "client" ? "Client" : "Internal"} review open ·{" "}
                  {openRequest.reviewers.filter((seat) => seat.state === "pending").length} waiting
                </span>
              ) : null}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Button type="button" variant="outline" className="min-h-11" disabled>
                <MessageSquareIcon className="size-4" />
                Request changes
              </Button>
              <Button type="button" className="min-h-11" disabled>
                <CheckCircle2Icon className="size-4" />
                Approve cut
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">Deciding from this screen is coming soon.</p>
          </div>
        ) : null}

        <div className="flex flex-1 flex-col rounded-md border border-border bg-card p-4">
          <h2 className="text-sm font-medium text-foreground">
            Timestamped notes ({String(comments.length).padStart(2, "0")})
          </h2>

          <div className="mt-3 flex-1 space-y-2.5 overflow-y-auto max-h-96">
            {comments.length === 0 ? (
              <p className="py-6 text-center text-xs text-muted-foreground">
                Pause on any frame to leave a timestamped note or sketch.
              </p>
            ) : (
              comments.map((comment) => (
                <button
                  key={comment.id}
                  type="button"
                  onClick={() => seekToMs(comment.timestampMs)}
                  className="w-full rounded border border-border bg-background p-3 text-left transition-colors hover:bg-accent/50"
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-foreground">
                      {comment.authorDisplayName}
                    </span>
                    <span className="font-mono tabular-nums text-studio-red">
                      {formatTimecodeMs(comment.timestampMs, fps)}
                    </span>
                  </div>
                  <p className="mt-1.5 text-sm text-muted-foreground">
                    {comment.body}
                  </p>
                </button>
              ))
            )}
          </div>

          {canComment ? (
            <form
              onSubmit={handleSubmitComment}
              className="mt-4 space-y-2.5 border-t border-border pt-3"
            >
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span className="font-mono tabular-nums">
                  At {formatTimecodeMs(currentMs, fps)}
                </span>
                {canChooseVisibility ? (
                  <Select
                    value={commentVisibility}
                    onValueChange={(v) =>
                      setCommentVisibility(v as CommentVisibility)
                    }
                  >
                    <SelectTrigger className="h-7 w-28 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {canShareWithClient ? (
                        <SelectItem value="client">Client</SelectItem>
                      ) : null}
                      <SelectItem value="internal">Internal</SelectItem>
                    </SelectContent>
                  </Select>
                ) : null}
              </div>

              <textarea
                value={commentBody}
                onChange={(e) => setCommentBody(e.target.value)}
                rows={2}
                placeholder="Frame-specific feedback..."
                className="w-full rounded-md border border-border bg-input px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              />

              <Button
                type="submit"
                className="min-h-11 w-full"
                disabled={submittingComment || !commentBody.trim()}
              >
                {submittingComment ? "Posting..." : "Post note"}
              </Button>
            </form>
          ) : null}
        </div>
      </aside>
      ) : null}

      <Dialog open={shareOpen} onOpenChange={setShareOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Share for review</DialogTitle>
            <DialogDescription>
              Create an accountless review link. Guests enter their name and email before commenting or approving.
            </DialogDescription>
          </DialogHeader>
          {shareUrl ? (
            <div className="space-y-3">
              <Label htmlFor="generated-share-url">Share URL</Label>
              <Input
                id="generated-share-url"
                readOnly
                value={shareUrl}
                className="min-h-11 font-mono text-xs"
              />
              <DialogFooter>
                <Button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(shareUrl);
                    toast.success("Copied share link.");
                  }}
                >
                  Copy link
                </Button>
              </DialogFooter>
            </div>
          ) : (
            <form onSubmit={handleGenerateShare} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="share-passcode">Optional passcode</Label>
                <Input
                  id="share-passcode"
                  type="password"
                  value={sharePasscode}
                  onChange={(e) => setSharePasscode(e.target.value)}
                  placeholder="Leave blank for open link"
                  className="min-h-11"
                />
              </div>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShareOpen(false)}
                >
                  Cancel
                </Button>
                <Button type="submit">Generate link</Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
