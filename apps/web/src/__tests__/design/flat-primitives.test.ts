import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The files that hold only flat code. Button, Input, EmptyState and ThumbnailFrame
 * also carry the older look; their flat side is checked by rendering, in ui/flat-controls
 * and ui/flat-media.
 */
const FLAT_FILES = [
  "action-menu",
  "breadcrumbs",
  "drawer",
  "filter-bar",
  "hairline",
  "icon-button",
  "initial",
  "inline-label",
  "inline-select",
  "inline-text",
  "media-grid",
  "menu",
  "owner-stack",
  "row-list",
  "section",
  "section-header",
  "select",
  "side-panel",
  "status-label",
  "textarea",
  "toolbar",
  "tree",
  "underline-tabs",
  "view-toggle",
];
/** Round because they are avatars, the one use besides dots (DESIGN_SYSTEM 2.5). */
const AVATARS = new Set(["initial"]);

const source = (name: string) =>
  readFileSync(path.resolve(import.meta.dirname, `../../components/ui/${name}.tsx`), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

/** Every class-like word of every string in the file, without its variants. */
const strings = (name: string) => [...source(name).matchAll(/"([^"\n]*)"/g)].map((m) => m[1] as string);
const utilities = (name: string) =>
  strings(name)
    .flatMap((s) => s.split(/\s+/))
    .map((word) => word.replace(/^(?:[a-z-]+(?:\[[^\]]*\])?:|\[[^\]]*\]:)+/, ""));

/** DESIGN_SYSTEM 2.5: 4, 8, 12, 16, 20, 24, 32, and the 48 of section 12.2. */
const SPACING_SCALE = new Set(["0", "1", "2", "3", "4", "5", "6", "8", "12", "gutter"]);

it.each([...FLAT_FILES, "button", "input", "empty-state"])("%s never removes the focus ring", (name) => {
  // The one exception: a tonal card's link hands its ring to the card, which must then draw it.
  const handed = name === "media-grid" ? /focus-visible:outline-none/g : null;
  if (handed) expect(source(name)).toContain("has-[[data-media-target]:focus-visible]:outline-2");
  expect(handed ? source(name).replace(handed, "") : source(name)).not.toMatch(/outline-(none|hidden|0|transparent)\b/);
});

describe.each(FLAT_FILES)("flat primitive %s", (name) => {
  it("has no radius but the 2px of controls and floating layers", () => {
    // A tonal card (12.8) has the panel's 4px, and the picture at its head follows that corner.
    const allowed = ["rounded-control", ...(AVATARS.has(name) ? ["rounded-full"] : []), ...(name === "media-grid" ? ["rounded-t-panel"] : [])];
    expect(utilities(name).filter((u) => /^rounded/.test(u) && !allowed.includes(u))).toEqual([]);
  });

  it("uses only the spacing scale", () => {
    const steps = utilities(name).flatMap((u) => {
      const m = u.match(/^-?(?:[mp][trblxyse]?|gap(?:-[xy])?|space-[xy])-(.+)$/);
      return m && m[1] !== "auto" && m[1] !== "px" ? [m[1] as string] : [];
    });
    expect(steps.filter((step) => !SPACING_SCALE.has(step))).toEqual([]);
  });

  it("uses one icon weight", () => {
    // A `CodecIcon` is filled shapes, with no stroke to set.
    const icons = source(name).match(/<(?!Codec)(?:[A-Z]\w*)?Icon\b[^>]*>/g) ?? [];
    expect(icons.filter((icon) => !icon.includes("strokeWidth={ICON_STROKE}"))).toEqual([]);
  });
});
