"use client";

import * as React from "react";
import { MediaGlyph } from "@/components/ui/media-glyph";
import type { FrameImage } from "@/lib/storyboard-wire";
import { cn } from "@/lib/cn";

/**
 * A frame's picture, or the word for why there is none. The signed address is not put through the optimiser.
 * `eager`: a page read from top to bottom, printed or captured whole, leaves no picture waiting for a scroll.
 */
export function FramePicture({ image, ratio, alt, large, eager }: { image: FrameImage | null; ratio: string; alt: string; large?: boolean; eager?: boolean }) {
  const [broken, setBroken] = React.useState<string | null>(null);
  const src = large ? image?.displayUrl : (image?.thumbUrl ?? image?.displayUrl);
  const shape = "block w-full border border-frame bg-surface";
  const style = { aspectRatio: ratio.replace(":", " / ") };
  if (image?.status === "uploading") return <span style={style} className={cn(shape, "flex animate-pulse items-center justify-center text-caption text-fg-muted")}>Processing image</span>;
  if (image?.status === "failed") return <span style={style} className={cn(shape, "flex items-center justify-center text-caption text-status-urgent-fg")}>Image failed</span>;
  if (!src || broken === src) return <MediaGlyph shape="image" label="No image" />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={alt} loading={eager ? "eager" : "lazy"} decoding="async" style={style} className={cn(shape, "object-contain")} onError={() => setBroken(src)} />;
}
