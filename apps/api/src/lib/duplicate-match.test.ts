import { describe, expect, it } from "vitest";
import { nameSimilarity, normalizeCutName } from "./duplicate-match.js";

describe("normalizeCutName", () => {
  it.each([
    ["Hero Film v2.mp4", "hero film"],
    ["hero_film_final.mov", "hero film"],
    ["Hero-Film (1)", "hero film"],
    ["Hero Film_v3_FINAL.mp4", "hero film"],
    ["Semifinal.mp4", "semifinal"],
    ["Reel 1.5", "reel 1 5"],
    ["final.mp4", "final"],
  ])("reads %s as %s", (name, expected) => {
    expect(normalizeCutName(name)).toBe(expected);
  });
});

describe("nameSimilarity", () => {
  it("matches the same cut under another version marker", () => {
    expect(nameSimilarity("Launch teaser v1.mp4", "launch_teaser_final.mp4")).toBe(1);
  });

  it("matches a small spelling difference", () => {
    expect(nameSimilarity("Launch teaser", "Launch teasar")).toBeGreaterThanOrEqual(0.8);
  });

  it("never matches names whose numbers differ", () => {
    expect(nameSimilarity("Summer campaign reel 1", "Summer campaign reel 2")).toBe(0);
    expect(nameSimilarity("Episode 10", "Episode 1")).toBe(0);
  });

  it("does not match different names", () => {
    expect(nameSimilarity("Launch teaser", "Founder interview")).toBeLessThan(0.8);
  });
});
