import { describe, expect, it } from "vitest";
import { formatTimecode } from "@/components/ui/timecode";

describe("formatTimecode", () => {
  it("formats MM:SS in lists", () => {
    expect(formatTimecode(0)).toBe("00:00");
    expect(formatTimecode(5_000)).toBe("00:05");
    expect(formatTimecode(14_999)).toBe("00:14");
    expect(formatTimecode(61_000)).toBe("01:01");
    expect(formatTimecode(754_000)).toBe("12:34");
  });

  it("formats MM:SS:FF in the player using the version fps", () => {
    expect(formatTimecode(14_500, { format: "player", fps: 24 })).toBe("00:14:12");
    expect(formatTimecode(14_500, { format: "player", fps: 30 })).toBe("00:14:15");
    expect(formatTimecode(999, { format: "player", fps: 25 })).toBe("00:00:24");
  });

  it("never reports a frame at or past the frame rate", () => {
    expect(formatTimecode(1_999.9, { format: "player", fps: 24 })).toBe("00:01:23");
  });

  it("leads with hours past an hour", () => {
    expect(formatTimecode(3_725_000)).toBe("1:02:05");
    expect(formatTimecode(3_725_000, { format: "player", fps: 24 })).toBe("1:02:05:00");
  });

  it("clamps bad input to zero", () => {
    expect(formatTimecode(-5)).toBe("00:00");
    expect(formatTimecode(Number.NaN)).toBe("00:00");
    expect(formatTimecode(1_000, { format: "player", fps: 0 })).toBe("00:01:00");
  });
});
