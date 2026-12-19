import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readTokens } from "./helpers";

const css = readFileSync(path.resolve(import.meta.dirname, "../../styles/theme.css"), "utf8");
const RAW_COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/i;

/** The body of `@utility track-hatch { ... }`. */
const utility = /@utility track-hatch\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";

describe("track-hatch", () => {
  it("defines --track-hatch from existing tokens", () => {
    const value = readTokens().raw.get("--track-hatch") ?? "";
    expect(value).toContain("repeating-linear-gradient(");
    const used = [...value.matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1] as string);
    expect(used.length).toBeGreaterThan(0);
    for (const name of used) expect([name, readTokens().has(name)]).toEqual([name, true]);
    expect(value).not.toMatch(RAW_COLOUR);
  });

  it("exposes it as a utility, with no raw colour", () => {
    expect(utility).toContain("var(--track-hatch)");
    expect(utility).toContain("var(--bg-inset)");
    expect(utility).not.toMatch(RAW_COLOUR);
  });
});
