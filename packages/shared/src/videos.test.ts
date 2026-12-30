import { describe, expect, it } from "vitest";
import { formatTimecodeMs } from "./videos.js";

describe("Phase 3 video contracts", () => {
  it("formats timecodes", () => {
    expect(formatTimecodeMs(65_500, 24)).toBe("01:05:12");
  });
});
