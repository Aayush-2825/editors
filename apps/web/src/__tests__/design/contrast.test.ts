import { describe, expect, it } from "vitest";
import {
  STATUS_NAMES,
  composite,
  contrast,
  luminance,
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

/** The four steps of Studio Graphite, from the page to what floats (section 2.1). */
const LADDER = [
  ["--surface-0", "#0b0b0e"],
  ["--surface-1", "#15151b"],
  ["--surface-2", "#1f1f27"],
  ["--surface-3", "#2a2a34"],
] as const;
const SURFACES = LADDER.map(([name]) => name);
const on = (names: readonly string[]) => names.flatMap((name) => SURFACES.map((bg) => [name, bg] as const));

describe("the surface ladder (section 2.1)", () => {
  it.each(LADDER)("%s is %s", (name, value) => {
    expect(t.raw.get(name)?.toLowerCase()).toBe(value);
  });

  it("gets lighter with each step", () => {
    const light = SURFACES.map((name) => luminance(hex(name)));
    expect(light).toEqual([...light].sort((a, b) => a - b));
    expect(new Set(light).size).toBe(SURFACES.length);
  });

  it.each([
    ["--bg-canvas", "--surface-0"],
    ["--bg-chrome", "--surface-1"],
    ["--bg-surface", "--surface-1"],
    ["--bg-inset", "--surface-2"],
    ["--bg-object", "--surface-2"],
    ["--bg-raised", "--surface-3"],
    ["--bg-selected", "--surface-3"],
    ["--bg-floating", "--surface-3"],
  ])("%s stands on %s, so that the ratios below hold for it", (role, step) => {
    expect(t.raw.get(role)).toBe(t.raw.get(step));
  });

  it("keeps the player stage apart from the ladder, and near black", () => {
    expect(["#000000", "#050505"]).toContain(t.raw.get("--media-stage"));
  });
});

describe("text contrast on all four surfaces (section 2.2)", () => {
  it.each(on(["--fg-strong", "--fg-primary", "--fg-secondary", "--fg-muted", "--accent-text"]))(
    "%s on %s is at least 4.5:1",
    (fg, bg) => {
      expect(contrast(hex(fg), hex(bg))).toBeGreaterThanOrEqual(TEXT);
    },
  );

  it.each(["--accent-bg", "--accent-bg-hover"])("--accent-fg on %s is at least 4.5:1", (fill) => {
    expect(contrast(hex("--accent-fg"), hex(fill))).toBeGreaterThanOrEqual(TEXT);
  });
});

describe("boundaries and focus on all four surfaces (3:1)", () => {
  it.each(on(["--border-control", "--focus-ring", "--accent-bg"]))("%s on %s is at least 3:1", (edge, bg) => {
    expect(contrast(hex(edge), hex(bg))).toBeGreaterThanOrEqual(UI);
  });

  it("--border-subtle stays decorative (below 3:1 is allowed, never used for controls)", () => {
    expect(contrast(hex("--border-subtle"), hex("--surface-1"))).toBeLessThan(UI);
  });

  it.each([
    ["--border-subtle", "#34343f"],
    ["--border-frame", "#44444f"],
    ["--border-control", "#767686"],
    ["--fg-muted", "#9494a3"],
    ["--status-progress-fg", "#cd9bfd"],
    ["--status-info-fg", "#7ab2fb"],
    ["--status-neutral-fg", "#b0b0b9"],
  ])("%s is the approved %s", (name, value) => {
    expect(t.raw.get(name)?.toLowerCase()).toBe(value);
  });

  // A panel that meets the page carries its hairline, because the tone alone hardly shows (1.08).
  it("never relies on tone alone between the page and a panel", () => {
    expect(contrast(hex("--surface-1"), hex("--surface-0"))).toBeLessThan(1.1);
    expect(contrast(hex("--border-subtle"), hex("--surface-1"))).toBeGreaterThan(1.4);
  });
});

describe("status colours (section 2.3)", () => {
  it.each(STATUS_NAMES)("%s: -fg on the 14% tint over every surface is 4.5:1", (name) => {
    const solid = hex(`--status-${name}-solid`);
    const fg = hex(`--status-${name}-fg`);
    for (const surface of SURFACES) {
      const tinted = composite(solid, 0.14, hex(surface));
      expect(contrast(fg, tinted), `${name} on ${surface}`).toBeGreaterThanOrEqual(TEXT);
    }
  });

  it.each(STATUS_NAMES)("%s: -on text on the solid fill is 4.5:1", (name) => {
    expect(contrast(hex(`--status-${name}-on`), hex(`--status-${name}-solid`))).toBeGreaterThanOrEqual(
      TEXT,
    );
  });

  it.each(STATUS_NAMES)("%s: the solid dot is 3:1 on every surface", (name) => {
    for (const surface of SURFACES) {
      expect(contrast(hex(`--status-${name}-solid`), hex(surface))).toBeGreaterThanOrEqual(UI);
    }
  });

  it("white on solid urgent fails 4.5:1, which is why -on exists", () => {
    expect(contrast(parseHex("#ffffff"), hex("--status-urgent-solid"))).toBeLessThan(TEXT);
  });
});

describe("the second part of a two-tone icon (--icon-secondary, section 2.1)", () => {
  it.each(["--surface-0", "--surface-1"])("reads at 3:1 or more on %s", (bg) => {
    expect(contrast(hex("--icon-secondary"), hex(bg))).toBeGreaterThanOrEqual(UI);
  });

  it("stays a step below the face of a folder", () => {
    expect(luminance(hex("--icon-secondary"))).toBeLessThan(luminance(hex("--folder-front")));
  });
});
