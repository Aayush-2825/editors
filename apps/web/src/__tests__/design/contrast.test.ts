import { describe, expect, it } from "vitest";
import {
  STATUS_NAMES,
  composite,
  contrast,
  parseHex,
  readTokens,
  type Rgb,
} from "./helpers";

const t = readTokens();
const hex = (name: string): Rgb => {
  const value = t.raw.get(name);
  if (!value) throw new Error(`missing token ${name}`);
  return parseHex(value);
};

const TEXT = 4.5;
const UI = 3;

describe("contrast helper", () => {
  it("matches the WCAG reference values", () => {
    expect(contrast(parseHex("#ffffff"), parseHex("#000000"))).toBeCloseTo(21, 1);
    expect(contrast(parseHex("#777777"), parseHex("#ffffff"))).toBeCloseTo(4.48, 1);
  });
});

describe("text contrast (sections 2.1 and 2.2)", () => {
  const surfaces = ["--bg-canvas", "--bg-inset", "--bg-surface", "--bg-raised", "--bg-selected"];

  it.each(
    ["--fg-strong", "--fg-primary", "--fg-secondary", "--fg-muted"].flatMap((fg) =>
      surfaces.map((bg) => [fg, bg] as const),
    ),
  )("%s on %s is at least 4.5:1", (fg, bg) => {
    expect(contrast(hex(fg), hex(bg))).toBeGreaterThanOrEqual(TEXT);
  });

  it("accent-fg on accent-bg is at least 4.5:1", () => {
    expect(contrast(hex("--accent-fg"), hex("--accent-bg"))).toBeGreaterThanOrEqual(TEXT);
  });
});

describe("boundaries and focus (3:1)", () => {
  it.each(["--bg-surface", "--bg-raised"])("--border-control on %s", (bg) => {
    expect(contrast(hex("--border-control"), hex(bg))).toBeGreaterThanOrEqual(UI);
  });

  it.each(["--bg-canvas", "--bg-surface", "--bg-raised"])("--focus-ring on %s", (bg) => {
    expect(contrast(hex("--focus-ring"), hex(bg))).toBeGreaterThanOrEqual(UI);
  });

  it("--border-subtle stays decorative (below 3:1 is allowed, never used for controls)", () => {
    expect(contrast(hex("--border-subtle"), hex("--bg-surface"))).toBeLessThan(UI);
  });
});

describe("status colours (section 2.3)", () => {
  it.each(STATUS_NAMES)("%s: -fg on the 14%% tint over surface and raised is 4.5:1", (name) => {
    const solid = hex(`--status-${name}-solid`);
    const fg = hex(`--status-${name}-fg`);
    for (const surface of ["--bg-surface", "--bg-raised"]) {
      const tinted = composite(solid, 0.14, hex(surface));
      expect(contrast(fg, tinted), `${name} on ${surface}`).toBeGreaterThanOrEqual(TEXT);
    }
  });

  it.each(STATUS_NAMES)("%s: -on text on the solid fill is 4.5:1", (name) => {
    expect(contrast(hex(`--status-${name}-on`), hex(`--status-${name}-solid`))).toBeGreaterThanOrEqual(
      TEXT,
    );
  });

  it.each(STATUS_NAMES)("%s: the solid dot is 3:1 on surface and raised", (name) => {
    for (const surface of ["--bg-surface", "--bg-raised"]) {
      expect(contrast(hex(`--status-${name}-solid`), hex(surface))).toBeGreaterThanOrEqual(UI);
    }
  });

  it("white on solid urgent fails 4.5:1, which is why -on exists", () => {
    expect(contrast(parseHex("#ffffff"), hex("--status-urgent-solid"))).toBeLessThan(TEXT);
  });
});
