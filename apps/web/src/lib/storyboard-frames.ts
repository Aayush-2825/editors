/** Pure rules of a board's frames: order, pictures and what has changed since a version. */
import { STORYBOARD_IMAGE_MAX_BYTES, STORYBOARD_IMAGE_TYPES } from "@repo/shared";
import type { ReorderFrameInput } from "@repo/shared";
import type { Frame, FrameImage, VersionFrame } from "./storyboard-wire";

export const imageProblem = (file: Pick<File, "type" | "size">) =>
  (STORYBOARD_IMAGE_TYPES as readonly string[]).includes(file.type) && file.size > 0 && file.size <= STORYBOARD_IMAGE_MAX_BYTES ? null : "IMAGE_REJECTED";

/** Where a frame lands when it goes to place `to`, or null when it would not move. */
export function moveTarget(frames: readonly { id: string }[], id: string, to: number): Pick<ReorderFrameInput, "afterId" | "beforeId"> | null {
  const from = frames.findIndex((frame) => frame.id === id);
  if (from < 0 || to < 0 || to >= frames.length || to === from) return null;
  const others = frames.filter((frame) => frame.id !== id);
  return { afterId: others[to - 1]?.id ?? null, beforeId: others[to]?.id ?? null };
}

/** The picture without its signature, which changes from one read to the next. */
const pictureOf = (image: FrameImage | null) => image?.displayUrl?.split("?")[0] ?? "";

/** Whether the draft says anything the version does not: what a client would see, and the links. */
export function differsFromVersion(draft: readonly Frame[], version: readonly VersionFrame[]): boolean {
  if (draft.length !== version.length) return true;
  return draft.some((frame, at) => {
    const was = version[at]!;
    return (
      frame.id !== was.id ||
      frame.shotNumber !== was.shotNumber ||
      frame.caption !== was.caption ||
      frame.durationMs !== was.durationMs ||
      pictureOf(frame.image) !== pictureOf(was.image) ||
      frame.scriptBlockId !== was.scriptBlockId ||
      frame.taskId !== was.taskId ||
      frame.deliverableId !== was.deliverableId
    );
  });
}

/** `12.5s`, or nothing where no duration is set. */
export const secondsText = (durationMs: number | null) => (durationMs === null ? "" : `${durationMs / 1000}s`);

/** The number typed in seconds as milliseconds: null for empty, undefined for what is not a length. */
export function parseSeconds(text: string): number | null | undefined {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0 && value <= 600 ? Math.round(value * 1000) : undefined;
}
