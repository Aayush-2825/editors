/**
 * What the older look and @repo/ui owe WCAG 2.2: a focus that is seen (2.4.7, 2.4.11), red words
 * that can be read (1.4.3), edges of fields that can be seen (1.4.11), and controls that can be
 * hit (2.5.8). Read from the source: jsdom draws nothing.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { composite, contrast, parseHex, readTokens } from "./helpers";

const web = path.resolve(import.meta.dirname, "../..");
const ui = path.resolve(web, "../../../packages/ui/src/components");
const read = (...at: string[]) => readFileSync(path.join(...at), "utf8");
const css = read(web, "styles/theme.css").replace(/\/\*[\s\S]*?\*\//g, "");
const rule = (selector: string) => css.slice(css.indexOf(`${selector} {`)).split("}")[0]!;
const tokens = readTokens();
const hex = (name: string) => parseHex(tokens.raw.get(name)!);

const sources = [
  ...readdirSync(web, { recursive: true }).map(String).filter((f) => f.endsWith(".tsx") && !f.includes("__tests__")).map((f) => ({ file: f, text: read(web, f) })),
  ...readdirSync(ui).filter((f) => f.endsWith(".tsx")).map((f) => ({ file: `@repo/ui/${f}`, text: read(ui, f) })),
];

describe("focus", () => {
  it("is taken from nothing but a group that shows it itself, and a list that no key reaches", () => {
    const without = sources.flatMap(({ file, text }) => (/outline-(none|hidden|0)\b/.test(text) ? [file.replaceAll("\\", "/")] : []));
    expect(without.sort()).toEqual(["@repo/ui/input-group.tsx", "components/inbox/inbox-page.tsx", "components/ui/media-grid.tsx"]);
    expect(read(ui, "input-group.tsx")).toContain("has-[[data-slot=input-group-control]:focus-visible]:outline-2");
    // A tonal card draws its link's ring round itself, where the picture cannot cover it.
    expect(read(web, "components/ui/media-grid.tsx")).toContain("has-[[data-media-target]:focus-visible]:outline-2");
  });

  it("has a ring of 3:1 on every surface", () => {
    for (const surface of ["--surface-1", "--surface-2", "--surface-3"]) {
      expect(contrast(hex("--focus-ring"), hex(surface)), surface).toBeGreaterThanOrEqual(3);
    }
  });

  it("shows the skip link with room around its words: `not-sr-only` sets the padding to 0", () => {
    const link = read(web, "components/shell/skip-link.tsx");
    expect(link).toContain("focus:not-sr-only");
    expect(link).toContain("focus:px-4");
  });

  it("scrolls clear of the bars at the top and at the bottom", () => {
    expect(rule("html")).toContain("scroll-padding-top: calc(var(--topbar-h) + 8px)");
    expect(rule("html:has([data-bottom-bar])")).toContain("scroll-padding-bottom: calc(64px");
    expect(rule("html:has([data-bottom-composer])")).toContain("scroll-padding-bottom: calc(64px");
    expect(read(web, "components/shell/bottom-tab-bar.tsx")).toContain("data-bottom-bar");
    expect(read(web, "components/review/review-surface.tsx")).toContain("data-bottom-composer");
    expect(read(web, "components/ui/data-table.tsx")).toContain("scroll-pt-10");
  });
});

describe("red words", () => {
  it.each(["destructive", "studio-red"])("text-%s is 4.5:1, also on its own tint and under the pointer", (name) => {
    const colour = hex(tokens.raw.has(`--text-color-${name}`) ? `--text-color-${name}` : `--${name}`);
    for (const surface of ["--surface-1", "--surface-2", "--surface-3"]) {
      for (const tint of [0, 0.1, 0.12, 0.15]) {
        const under = composite(hex("--status-urgent-solid"), tint, hex(surface));
        expect(contrast(colour, under), `${surface} at ${tint}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe("the edge of a field", () => {
  it("is never the decorative hairline", () => {
    const faint = sources.flatMap(({ file, text }) =>
      [...text.matchAll(/<(?:input|select|textarea|Input|Textarea|SelectTrigger)\b(?:=>|[^<>]|\{[^}]*\})*?>/g)]
        .filter(([tag]) => /border-(border|subtle)\b/.test(tag))
        .map(() => file),
    );
    expect(faint).toEqual([]);
    for (const name of ["button", "input", "textarea", "select", "checkbox"]) {
      expect(read(ui, `${name}.tsx`), name).toContain("border-input");
    }
    expect(/variant: \{[\s\S]*?size:/.exec(read(ui, "button.tsx"))![0]).not.toContain("border-border");
    expect(contrast(hex("--input"), hex("--surface-1"))).toBeGreaterThanOrEqual(3);
  });
});

describe("what can be hit", () => {
  /** A layer over a control: its size plus the inset on both sides, from inside a 1px edge. */
  const hit = (size: number, text: string, prefix: string) => {
    const inset = new RegExp(`(?<=["\\s])${prefix}after:-inset-([\\d.]+)`).exec(text)?.[1];
    return size - 2 + 2 * 4 * Number(inset ?? 0);
  };

  it.each([
    ["the switch of @repo/ui", ui, "switch.tsx", 18.4],
    ["the checkbox of @repo/ui", ui, "checkbox.tsx", 16],
    ["our checkbox", path.join(web, "components/ui"), "checkbox.tsx", 16],
  ])("%s: 24px, and 44 on touch", (_name, dir, file, size) => {
    const text = read(dir, file);
    expect(hit(size, text, "")).toBeGreaterThanOrEqual(24);
    expect(hit(size, text, "pointer-coarse:")).toBeGreaterThanOrEqual(44);
  });

  it("buttons and close buttons of the older look: 44 on touch", () => {
    for (const text of [read(ui, "button.tsx"), read(web, "components/ui/button.tsx").split("flatButtonVariants")[0]!]) {
      expect(text).toContain("pointer-coarse:min-h-11 pointer-coarse:min-w-11");
    }
    for (const text of [read(ui, "dialog.tsx"), read(ui, "sheet.tsx"), read(web, "components/ui/dialog.tsx")]) {
      expect(text).toContain("pointer-coarse:size-11");
    }
  });

  it("the close button of a toast, 20px: 24, and 44 on touch", () => {
    const layers = css.split("[data-sonner-toast] [data-close-button]::after {").map((part) => part.split("}")[0]!);
    expect(layers.some((layer) => layer.includes("inset: -3px"))).toBe(true);
    const touch = /@media \(pointer: coarse\) \{\s*\[data-sonner-toast\] \[data-close-button\]::after \{([^}]*)\}/.exec(css)?.[1];
    expect(touch).toContain("inset: -6px -19px -20px -7px");
  });
});
