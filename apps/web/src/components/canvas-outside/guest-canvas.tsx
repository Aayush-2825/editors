"use client";

import * as React from "react";
import { sharePlaylist } from "@/lib/playback";
import { useGuestShare } from "@/lib/use-guest-share";
import { OutsideCanvasView } from "./outside-canvas";
import { NoteThreads } from "./publication-notes";

/** A share link of a canvas: what is published now, and what was said on it. Nothing to write. */
export function GuestCanvas() {
  const { token, share } = useGuestShare();
  if (!share.canvas) return <p className="py-6 text-body text-fg-secondary">There is nothing to see here yet.</p>;
  return (
    <div className="flex flex-col gap-4 py-4">
      <h1 className="text-h2 text-fg-strong">Canvas</h1>
      <OutsideCanvasView canvas={share.canvas} playUrl={(versionId) => sharePlaylist(token, versionId)} />
      <section aria-label="Comments">
        <NoteThreads comments={share.canvas.comments} />
      </section>
    </div>
  );
}
