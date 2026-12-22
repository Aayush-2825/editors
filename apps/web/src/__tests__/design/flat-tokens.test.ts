import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cn } from "@/lib/cn";
import { STATUS_NAMES, contrast, parseHex, readTokens, type Rgb } from "./helpers";

const css = readFileSync(path.resolve(import.meta.dirname, "../../styles/theme.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);
const t = readTokens();
const hex = (name: string): Rgb => parseHex(t.raw.get(name) ?? "");

/** The body of the first rule whose selector is exactly `selector`. */
const rule = (selector: string) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return css.match(new RegExp(`(?:^|[}{;])\\s*${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
};
const inRule = (selector: string, name: string) => rule(selector).match(new RegExp(`${name}:\\s*([^;]+);`))?.[1];

/** Every surface that a flat control, a row or a focus ring can sit on. */
const PAGE_SURFACES = ["--bg-canvas", "--bg-inset", "--bg-surface", "--bg-raised"];
const ALL_SURFACES = [...PAGE_SURFACES, "--bg-selected"];

describe("flat tokens: contrast on every surface (DESIGN_SYSTEM 8 and 12.2)", () => {
  it.each(PAGE_SURFACES)("--border-control on %s is at least 3:1", (bg) => {
    expect(contrast(hex("--border-control"), hex(bg))).toBeGreaterThanOrEqual(3);
  });

  it.each(ALL_SURFACES)("--focus-ring on %s is at least 3:1", (bg) => {
    expect(contrast(hex("--focus-ring"), hex(bg))).toBeGreaterThanOrEqual(3);
  });

  it.each(STATUS_NAMES.flatMap((name) => ALL_SURFACES.map((bg) => [name, bg] as const)))(
    "status %s as plain text on %s is at least 4.5:1",
    (name, bg) => {
      expect(contrast(hex(`--status-${name}-fg`), hex(bg))).toBeGreaterThanOrEqual(4.5);
    },
  );
});

describe("focus ring", () => {
  it("is a 2px solid outline in --focus-ring, 2px away, on everything focusable", () => {
    expect(rule(":focus-visible")).toMatch(/outline:\s*2px solid var\(--focus-ring\);/);
    expect(rule(":focus-visible")).toMatch(/outline-offset:\s*2px;/);
  });
});

describe("flat sizes (DESIGN_SYSTEM 2.5, 2.7 and 12.5)", () => {
  it("gives controls a 2px radius", () => {
    expect(t.raw.get("--radius-control")).toBe("2px");
  });

  it.each([
    ["the default", null, "36px", "28px"],
    ["compact", '[data-density="compact"]', "36px", "28px"],
    ["comfortable", '[data-density="comfortable"]', "44px", "36px"],
  ])("%s density: rows and controls", (_name, selector, row, control) => {
    const value = (name: string) => (selector ? inRule(selector, name) : t.raw.get(name));
    expect(value("--row-h-flat")).toBe(row);
    expect(value("--control-h-flat")).toBe(control);
  });

  it("sets the tree row to 28px and its indent to 12px", () => {
    expect(t.raw.get("--tree-row-h")).toBe("28px");
    expect(t.raw.get("--tree-indent")).toBe("12px");
  });

  it("sets a section title to 14/20/600", () => {
    expect(t.raw.get("--text-section")).toBe("14px");
    expect(t.raw.get("--text-section--line-height")).toBe("20px");
    expect(t.raw.get("--text-section--font-weight")).toBe("600");
  });

  it.each(["--spacing-row-flat", "--spacing-control-flat", "--spacing-tree-row", "--radius-control", "--text-section"])(
    "%s is a Tailwind theme key",
    (name) => {
      expect(t.theme.has(name)).toBe(true);
    },
  );
});

describe("cn knows the flat names", () => {
  it("keeps a colour beside the section size, and lets the 2px radius win over a pill", () => {
    expect(cn("text-section", "text-fg-strong")).toBe("text-section text-fg-strong");
    expect(cn("rounded-full", "rounded-control")).toBe("rounded-control");
  });
});

describe("screens that have not moved keep their sizes", () => {
  it.each([
    ["--radius-sm", "4px"],
    ["--row-h", "44px"],
    ["--control-h", "32px"],
    ["--text-h2", "17px"],
  ])("%s is still %s", (name, value) => {
    expect(t.raw.get(name)).toBe(value);
  });
});
