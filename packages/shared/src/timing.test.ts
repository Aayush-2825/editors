import { describe, expect, it } from "vitest";
import {
  clampFrame,
  formatFrameTimecode,
  frameFromCurrentTime,
  frameFromMediaTime,
  nominalFps,
  proxyRate,
  seekTimeForFrame,
  timestampMsForFrame,
  type FrameRate,
} from "./timing.js";

/** `.planning/B2-PLAN.md` §A3: frame 1800 at every supported rate. */
const FIXTURES: Array<{
  label: string;
  rate: FrameRate;
  nominal: number;
  seek: number;
  timecode: string;
}> = [
  { label: "23.976", rate: { num: 24000, den: 1001 }, nominal: 24, seek: 75.095854, timecode: "00:01:15:00" },
  { label: "24", rate: { num: 24, den: 1 }, nominal: 24, seek: 75.020833, timecode: "00:01:15:00" },
  { label: "25", rate: { num: 25, den: 1 }, nominal: 25, seek: 72.02, timecode: "00:01:12:00" },
  { label: "29.97 NDF", rate: { num: 30000, den: 1001 }, nominal: 30, seek: 60.076683, timecode: "00:01:00:00" },
  { label: "30", rate: { num: 30, den: 1 }, nominal: 30, seek: 60.016667, timecode: "00:01:00:00" },
  { label: "59.94", rate: { num: 60000, den: 1001 }, nominal: 60, seek: 30.038342, timecode: "00:00:30:00" },
  { label: "119.88", rate: { num: 120000, den: 1001 }, nominal: 120, seek: 15.019171, timecode: "00:00:15:00" },
];

const pad = (n: number) => String(n).padStart(2, "0");

describe.each(FIXTURES)("$label fps", ({ rate, nominal, seek, timecode }) => {
  const tenHours = 10 * 3600 * nominal + 1;
  const frames = [0, 1, nominal - 1, nominal, 1800, tenHours];

  it("has the expected nominal rate, seek time and timecode at frame 1800", () => {
    expect(nominalFps(rate)).toBe(nominal);
    expect(seekTimeForFrame(1800, rate)).toBeCloseTo(seek, 6);
    expect(formatFrameTimecode(1800, rate)).toBe(timecode);
  });

  it("counts timecode from frames at the edges", () => {
    expect(formatFrameTimecode(0, rate)).toBe("00:00:00:00");
    expect(formatFrameTimecode(1, rate)).toBe("00:00:00:01");
    expect(formatFrameTimecode(nominal - 1, rate)).toBe(`00:00:00:${pad(nominal - 1)}`);
    expect(formatFrameTimecode(nominal, rate)).toBe("00:00:01:00");
    expect(formatFrameTimecode(tenHours, rate)).toBe("10:00:00:01");
  });

  it("clamps to the first and last frame", () => {
    expect(clampFrame(-3, 1801)).toBe(0);
    expect(clampFrame(1800, 1801)).toBe(1800);
    expect(clampFrame(1801, 1801)).toBe(1800);
    expect(clampFrame(1801, null)).toBe(1801);
  });

  it("round trips each reader with what it really gets", () => {
    const range = [...frames, ...Array.from({ length: 2000 }, (_, i) => i)];
    for (const f of range) {
      expect(frameFromMediaTime((f * rate.den) / rate.num, rate)).toBe(f);
      expect(frameFromCurrentTime(seekTimeForFrame(f, rate), rate)).toBe(f);
      expect(frameFromCurrentTime((f * rate.den) / rate.num, rate)).toBe(f);
    }
  });

  it("floors any time inside a frame for currentTime", () => {
    for (const f of frames) {
      for (const part of [0.01, 0.5, 0.99]) {
        expect(frameFromCurrentTime(((f + part) * rate.den) / rate.num, rate)).toBe(f);
      }
    }
  });

  it.each([0, 0.083, 1.48])("applies a start offset of %s s in both directions", (offset) => {
    for (const f of frames) {
      const presented = offset + (f * rate.den) / rate.num;
      expect(frameFromMediaTime(presented, rate, offset)).toBe(f);
      expect(seekTimeForFrame(f, rate, offset)).toBeCloseTo(offset + ((f + 0.5) * rate.den) / rate.num, 9);
      expect(frameFromCurrentTime(seekTimeForFrame(f, rate, offset), rate, offset)).toBe(f);
    }
  });
});

describe("timing helpers", () => {
  it("never reports a negative frame", () => {
    expect(frameFromMediaTime(0, { num: 25, den: 1 }, 1.48)).toBe(0);
    expect(frameFromCurrentTime(0, { num: 25, den: 1 }, 1.48)).toBe(0);
  });

  it("derives whole milliseconds from the exact rate", () => {
    expect(timestampMsForFrame(1800, { num: 24000, den: 1001 })).toBe(75075);
    expect(timestampMsForFrame(1800, { num: 30000, den: 1001 })).toBe(60060);
    expect(timestampMsForFrame(1800, { num: 25, den: 1 })).toBe(72000);
  });

  it("halves a rate above 60 fps the way the worker does", () => {
    expect(proxyRate({ num: 120000, den: 1001 })).toEqual({ num: 60000, den: 1001 });
    expect(proxyRate({ num: 300, den: 1 })).toEqual({ num: 75, den: 2 });
    expect(proxyRate({ num: 1000, den: 1 })).toEqual({ num: 125, den: 4 });
    expect(proxyRate({ num: 60, den: 1 })).toEqual({ num: 60, den: 1 });
    expect(proxyRate({ num: 24000, den: 1001 })).toEqual({ num: 24000, den: 1001 });
  });
});
