// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useFrameClock } from "@/components/review/use-frame-clock";
import { FakeVideo } from "./fake-video";

const RATES = [
  { num: 24000, den: 1001 },
  { num: 30000, den: 1001 },
  { num: 25, den: 1 },
];
const FRAMES = [0, 1, 23, 24, 1800];

const clock = (video: FakeVideo, rate = RATES[0]!, durationFrames: number | null = 2000, sourceKey = "v1") =>
  renderHook((props) => useFrameClock(props), {
    initialProps: { video: video.element, rate, durationFrames, sourceKey },
  });

afterEach(() => vi.restoreAllMocks());

describe.each([0, 0.083, 1.48])("a preview whose first frame is at %s s", (offset) => {
  describe.each(RATES)("at $num/$den", (rate) => {
    const startOf = (f: number) => offset + (f * rate.den) / rate.num;

    it("stores the same frame as a preview that starts at zero, and round trips it", () => {
      const video = new FakeVideo();
      const { result } = clock(video, rate);
      act(() => video.present(offset));
      expect(result.current.frame).toBe(0);

      for (const frame of FRAMES) {
        // Playback reaches the frame: this is the number a comment would store.
        act(() => video.present(startOf(frame)));
        expect(result.current.frame).toBe(frame);

        // Clicking that comment seeks to the frame's centre, offset included.
        act(() => video.present(startOf(500)));
        act(() => result.current.seekToFrame(frame));
        expect(video.currentTime).toBeCloseTo(offset + ((frame + 0.5) * rate.den) / rate.num, 6);

        // The browser then presents the frame covering that time.
        act(() => video.present(startOf(frame)));
        expect(result.current.frame).toBe(frame);
      }
    });
  });
});

describe("useFrameClock calibration", () => {
  const rate = { num: 25, den: 1 };

  it("holds a seek asked for before the first frame, so it cannot become the offset", () => {
    const video = new FakeVideo();
    const { result } = clock(video, rate);
    act(() => result.current.seekToFrame(100));
    expect(video.seeks).toEqual([]);
    expect(result.current.frame).toBe(100);

    act(() => video.present(1.48));
    expect(video.currentTime).toBeCloseTo(1.48 + 100.5 / 25, 6);
    expect(result.current.frame).toBe(100);
  });

  it("measures the offset again for another source", () => {
    const video = new FakeVideo();
    const { result, rerender } = clock(video, rate);
    act(() => video.present(1.48));

    rerender({ video: video.element, rate, durationFrames: 2000, sourceKey: "v2" });
    expect(result.current.frame).toBe(0);
    act(() => video.present(0.083));
    act(() => video.present(0.083 + 50 / 25));
    expect(result.current.frame).toBe(50);
  });

  it("clamps to the last frame", () => {
    const video = new FakeVideo();
    const { result } = clock(video, rate, 100);
    act(() => video.present(0));
    act(() => result.current.seekToFrame(500));
    expect(video.currentTime).toBeCloseTo(99.5 / 25, 6);
    expect(result.current.frame).toBe(99);
  });

  it("falls back to currentTime, rounding down, without requestVideoFrameCallback", () => {
    const video = new FakeVideo({ frameCallbacks: false });
    const { result } = clock(video, rate);
    act(() => video.tick(10.99 / 25));
    expect(result.current.frame).toBe(10);
    act(() => result.current.seekToFrame(40));
    expect(video.currentTime).toBeCloseTo(40.5 / 25, 6);
  });

  it("reports playing, and pauses when it seeks", () => {
    const video = new FakeVideo();
    const { result } = clock(video, rate);
    act(() => video.present(0));
    act(() => result.current.togglePlay());
    expect(result.current.playing).toBe(true);
    act(() => result.current.seekToFrame(3));
    expect(result.current.playing).toBe(false);
  });
});
