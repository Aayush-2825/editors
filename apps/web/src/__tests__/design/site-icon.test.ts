/** The site's own icon: Next.js serves both files of `app` and links to them, so no page asks for one that is not there. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const app = path.resolve(import.meta.dirname, "../../app");
const theme = readFileSync(path.join(app, "../styles/theme.css"), "utf8");
const token = (name: string) => theme.match(new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, "i"))![1]!.toLowerCase();

describe("site icon", () => {
  it("is an .ico with the sizes of a tab, a shortcut and a pinned page", () => {
    const icon = readFileSync(path.join(app, "favicon.ico"));
    expect([icon.readUInt16LE(0), icon.readUInt16LE(2)]).toEqual([0, 1]);
    const sizes = Array.from({ length: icon.readUInt16LE(4) }, (_, index) => icon.readUInt8(6 + index * 16));
    expect(sizes).toEqual([16, 32, 48]);
  });

  it("is flat, in the colours of the theme", () => {
    const svg = readFileSync(path.join(app, "icon.svg"), "utf8");
    expect(svg).not.toMatch(/gradient|filter|\srx=|opacity/i);
    expect(new Set(svg.toLowerCase().match(/#[0-9a-f]{3,8}/g))).toEqual(new Set([token("--media-stage"), token("--fg-strong")]));
  });
});
