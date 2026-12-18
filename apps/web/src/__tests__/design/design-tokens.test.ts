import { describe, expect, it } from "vitest";
import * as tokens from "@/lib/design-tokens";
import { readTokens } from "./helpers";

const COLOUR = /#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/gi;
const norm = (v: string) => v.toLowerCase().replace(/\s+/g, "");

const theme = readTokens();
const themeValues = new Set([...theme.raw.values()].flatMap((v) => (v.match(COLOUR) ?? []).map(norm)));

/** Every colour string in each exported object, by export name. */
function coloursByExport(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [name, value] of Object.entries(tokens)) {
    if (name === "colorExceptions") continue;
    const found: string[] = [];
    const walk = (v: unknown) => {
      if (typeof v === "string") found.push(...(v.match(COLOUR) ?? []));
      else if (v && typeof v === "object") Object.values(v).forEach(walk);
    };
    walk(value);
    if (found.length > 0) out.set(name, found);
  }
  return out;
}

describe("design-tokens.ts", () => {
  const exceptions = new Map<string, string>(tokens.colorExceptions.map((e) => [e.export, e.reason]));

  it("mirrors theme.css for every colour that is not a listed exception", () => {
    for (const [name, colours] of coloursByExport()) {
      if (exceptions.has(name)) continue;
      for (const colour of colours) {
        expect(themeValues.has(norm(colour)), `${name}: ${colour} is not declared in theme.css and ${name} is not in colorExceptions`).toBe(true);
      }
    }
  });

  it("gives every exception a reason and keeps the list free of stale entries", () => {
    const withColours = coloursByExport();
    for (const entry of tokens.colorExceptions) {
      expect(entry.reason.trim().length, entry.export).toBeGreaterThan(20);
      expect(withColours.has(entry.export), `${entry.export} no longer holds a colour`).toBe(true);
    }
    expect(new Set(tokens.colorExceptions.map((e) => e.export)).size).toBe(tokens.colorExceptions.length);
  });

  it("does not list an export as an exception when all its colours are theme tokens", () => {
    for (const entry of tokens.colorExceptions) {
      const colours = coloursByExport().get(entry.export) ?? [];
      expect(
        colours.some((c) => !themeValues.has(norm(c))),
        `${entry.export} only holds theme colours; remove it from colorExceptions`,
      ).toBe(true);
    }
  });

  it("keeps the annotation stroke on the urgent status colour", () => {
    expect(norm(tokens.annotationStroke)).toBe(norm(theme.raw.get("--status-urgent-solid") ?? ""));
  });

  it("keeps the browser chrome colour on the canvas background", () => {
    expect(norm(tokens.themeColor)).toBe(norm(theme.raw.get("--bg-canvas") ?? ""));
  });
});
