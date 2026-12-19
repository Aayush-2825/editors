import * as React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { VideoReviewPlayer } from "@/components/video/video-review-player";

vi.mock("hls.js", () => ({ default: { isSupported: () => false } }));

type FrameCallback = (now: number, metadata: { mediaTime: number }) => void;
let frameCallbacks: FrameCallback[] = [];
const present = (mediaTime: number) =>
  act(() => {
    const pending = frameCallbacks;
    frameCallbacks = [];
    pending.forEach((callback) => callback(0, { mediaTime }));
  });

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.assign(HTMLVideoElement.prototype, {
    requestVideoFrameCallback: (callback: FrameCallback) => frameCallbacks.push(callback),
    cancelVideoFrameCallback: () => {},
  });
  HTMLMediaElement.prototype.pause = () => {};
});
afterEach(() => {
  frameCallbacks = [];
});

const player = (onPostComment = vi.fn().mockResolvedValue(undefined)) => (
  <VideoReviewPlayer
    title="Teaser"
    hlsMasterUrl="/master.m3u8"
    version={{
      id: "v1",
      versionNumber: 1,
      fpsNum: 24000,
      fpsDen: 1001,
      durationFrames: 2000,
      width: 1920,
      height: 1080,
      transcodeStatus: "ready",
      isClientVisible: false,
    }}
    comments={[
      {
        id: "c1",
        versionId: "v1",
        parentId: null,
        authorDisplayName: "Priya",
        timestampMs: null,
        frameNumber: null,
        body: "Overall note",
        visibility: "internal",
        resolvedAt: null,
        createdAt: "2026-12-01T00:00:00Z",
      },
    ]}
    openRequest={null}
    onPostComment={onPostComment}
  />
);

describe("review player comments", () => {
  it("sends the presented frame, measured from the first frame, and nothing else about time", async () => {
    const post = vi.fn().mockResolvedValue(undefined);
    render(player(post));
    present(1.48);
    present(1.48 + (1800 * 1001) / 24000);
    expect(screen.getByText("At 00:01:15:00")).toBeDefined();

    fireEvent.change(screen.getByPlaceholderText("Frame-specific feedback..."), { target: { value: "Cut" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Post note" }));
    });
    expect(post).toHaveBeenCalledWith({ frame: 1800, body: "Cut", visibility: "client" });
  });

  it("offers no drawing and shows a general note without a time", () => {
    render(player());
    expect(screen.queryByRole("button", { name: /Annotate|sketch|Draw/i })).toBeNull();
    expect(screen.getByText("General")).toBeDefined();
  });
});
