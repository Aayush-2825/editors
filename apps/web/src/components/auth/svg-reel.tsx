"use client";

import * as React from "react";
import { BrandMark, CLIP_COLORS } from "@repo/ui";
import { reelColors } from "@/lib/design-tokens";

function formatFrameTimecode(totalFrames: number): string {
  const fps = 24;
  const f = totalFrames % fps;
  const totalSec = Math.floor(totalFrames / fps);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = 1 + Math.floor(totalSec / 3600);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)}:${pad(f)}`;
}

export function SvgTimelineReel({ compact = false }: { compact?: boolean }) {
  const [frames, setFrames] = React.useState(0);
  const [sweeping, setSweeping] = React.useState(false);

  React.useEffect(() => {
    const onType = () => setFrames((prev) => prev + 1);
    const onSweep = () => setSweeping(true);
    window.addEventListener("codec:auth-typing", onType);
    window.addEventListener("codec:auth-success", onSweep);
    return () => {
      window.removeEventListener("codec:auth-typing", onType);
      window.removeEventListener("codec:auth-success", onSweep);
    };
  }, []);

  if (compact) {
    return (
      <div className="flex h-full w-full items-center justify-between bg-surface px-4">
        <div className="flex items-center gap-2.5">
          <span className="flex size-8 items-center justify-center rounded-md bg-accent-bg text-accent-fg">
            <BrandMark className="size-4" />
          </span>
          <span className="text-label text-foreground">Codec Studio</span>
        </div>
        <span className="studio-tabular font-mono text-caption text-muted-foreground">
          {formatFrameTimecode(frames)}
        </span>
      </div>
    );
  }

  return (
    <div className="flex h-full w-full flex-col justify-between bg-canvas p-8">
      {/* Top Brand + Timecode */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <span className="flex size-8 items-center justify-center rounded-md bg-accent-bg text-accent-fg">
            <BrandMark className="size-4" />
          </span>
          <span className="text-label text-foreground">Codec Studio</span>
        </div>
        <span className="studio-tabular font-mono text-caption text-muted-foreground">
          {formatFrameTimecode(frames)}
        </span>
      </div>

      {/* Center: Clean Frame.io-inspired Edit Suite Player + Labeled Timeline */}
      <div className="mx-auto flex w-full max-w-150 flex-col gap-3">
        {/* 16:9 Review Player */}
        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          <div className="relative aspect-video w-full bg-canvas">
            <svg
              viewBox="0 0 640 360"
              aria-hidden="true"
              className="h-full w-full"
            >
              {/* Subtle studio frame grid & safe-area guides */}
              <rect
                x="32"
                y="24"
                width="576"
                height="312"
                rx="2"
                fill="none"
                stroke={reelColors.frame}
                strokeWidth="1"
              />
              <line x1="320" y1="24" x2="320" y2="336" stroke={reelColors.grid} strokeWidth="1" />
              <line x1="32" y1="180" x2="608" y2="180" stroke={reelColors.grid} strokeWidth="1" />

              {/* Clean centered cinema play button */}
              <circle
                cx="320"
                cy="180"
                r="28"
                fill={reelColors.cell}
                stroke={reelColors.cellStroke}
                strokeWidth="1.5"
              />
              <path
                d="M314 169l18 11-18 11V169z"
                fill={reelColors.mark}
              />
            </svg>
          </div>

          {/* Player Scrubber Transport */}
          <div className="flex flex-col gap-2 border-t border-border bg-surface px-4 py-3">
            <div className="relative h-1.5 w-full rounded-full bg-raised">
              <div
                style={{ width: sweeping ? "100%" : "38%" }}
                className="h-full rounded-full bg-accent-bg transition-all duration-250 ease-out"
              />
              <span
                style={{ left: "24%", backgroundColor: CLIP_COLORS[1]!.hex }}
                className="absolute top-1/2 size-2 -translate-y-1/2 rounded-full"
              />
              <span
                style={{ left: "62%", backgroundColor: CLIP_COLORS[3]!.hex }}
                className="absolute top-1/2 size-2 -translate-y-1/2 rounded-full"
              />
            </div>
            <div className="flex items-center justify-between font-mono text-caption text-muted-foreground">
              <span>00:14:08</span>
              <span>01:30:00</span>
            </div>
          </div>
        </div>

        {/* Clean 3-Track Labeled Timeline */}
        <div className="relative overflow-hidden rounded-lg border border-border bg-surface p-3">
          <div className="flex flex-col gap-2">
            {/* V1 Track */}
            <div className="flex items-center gap-2">
              <span className="w-6 font-mono text-caption text-tertiary-foreground">V1</span>
              <div className="grid flex-1 grid-cols-12 gap-1.5">
                <div
                  style={{ borderColor: CLIP_COLORS[4]!.borderHex, backgroundColor: CLIP_COLORS[4]!.softBg }}
                  className="col-span-5 truncate rounded-md border px-2 py-1 text-caption text-foreground"
                >
                  Scene_04_Grade.mov
                </div>
                <div
                  style={{ borderColor: CLIP_COLORS[0]!.borderHex, backgroundColor: CLIP_COLORS[0]!.softBg }}
                  className="col-span-4 truncate rounded-md border px-2 py-1 text-caption text-foreground"
                >
                  Cut_B_Tight.mov
                </div>
                <div
                  style={{ borderColor: CLIP_COLORS[3]!.borderHex, backgroundColor: CLIP_COLORS[3]!.softBg }}
                  className="col-span-3 truncate rounded-md border px-2 py-1 text-caption text-foreground"
                >
                  End_Card
                </div>
              </div>
            </div>

            {/* A1 Track */}
            <div className="flex items-center gap-2">
              <span className="w-6 font-mono text-caption text-tertiary-foreground">A1</span>
              <div className="grid flex-1 grid-cols-12 gap-1.5">
                <div
                  style={{ borderColor: CLIP_COLORS[2]!.borderHex, backgroundColor: CLIP_COLORS[2]!.softBg }}
                  className="col-span-8 truncate rounded-md border px-2 py-1 text-caption text-foreground"
                >
                  Dialogue_Mix.wav
                </div>
                <div
                  style={{ borderColor: CLIP_COLORS[5]!.borderHex, backgroundColor: CLIP_COLORS[5]!.softBg }}
                  className="col-span-4 truncate rounded-md border px-2 py-1 text-caption text-foreground"
                >
                  Score_Stem.wav
                </div>
              </div>
            </div>
          </div>

          {/* Red Playhead */}
          <div
            style={{ left: sweeping ? "96%" : "42%" }}
            className="pointer-events-none absolute inset-y-0 w-px bg-accent-bg transition-all duration-250 ease-out"
          />
        </div>
      </div>

      {/* Bottom Caption */}
      <p className="text-caption text-tertiary-foreground">
        Post-production workspace
      </p>
    </div>
  );
}
