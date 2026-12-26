import { readFileSync } from "node:fs";
import path from "node:path";

export const STATUS_NAMES = [
  "urgent",
  "attention",
  "success",
  "progress",
  "info",
  "neutral",
] as const;
export const STATUS_PARTS = ["solid", "fg", "tint", "on"] as const;

export type Rgb = readonly [number, number, number];

const themePath = path.resolve(import.meta.dirname, "../../styles/theme.css");

export interface Tokens {
  /** Every `--name: value` declaration, first one wins; one that only names another has the value of that. */
  raw: Map<string, string>;
  /** Names declared in the `@theme inline` block. */
  theme: Set<string>;
  has(name: string): boolean;
}

export function readTokens(file = themePath): Tokens {
  const css = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const raw = new Map<string, string>();
  for (const m of css.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    const name = m[1] as string;
    if (!raw.has(name)) raw.set(name, (m[2] as string).trim());
  }
  const alias = (value: string) => value.match(/^var\((--[\w-]+)\)$/)?.[1];
  for (const name of raw.keys()) {
    const seen = new Set([name]);
    let value = raw.get(name) as string;
    for (let next = alias(value); next !== undefined && raw.has(next) && !seen.has(next); next = alias(value)) {
      seen.add(next);
      value = raw.get(next) as string;
    }
    raw.set(name, value);
  }
  const theme = new Set<string>();
  const start = css.indexOf("@theme inline");
  if (start >= 0) {
    const open = css.indexOf("{", start);
    let depth = 0;
    let end = open;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === "{") depth += 1;
      if (css[i] === "}") {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    for (const m of css.slice(open, end).matchAll(/(--[\w-]+)\s*:/g)) {
      theme.add(m[1] as string);
    }
  }
  return { raw, theme, has: (name) => raw.has(name) };
}

export function parseHex(value: string): Rgb {
  const h = value.trim().replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/i.test(h)) throw new Error(`not a 6-digit hex: ${value}`);
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

/** sRGB to linear light. 0.04045 is the threshold in the sRGB standard (WCAG 2.2 uses it). */
function channel(v: number): number {
  const s = v / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function luminance([r, g, b]: Rgb): number {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrast(a: Rgb, b: Rgb): number {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** `top` at `alpha` composited over opaque `bottom`. */
export function composite(top: Rgb, alpha: number, bottom: Rgb): Rgb {
  return [0, 1, 2].map((i) =>
    Math.round((top[i] as number) * alpha + (bottom[i] as number) * (1 - alpha)),
  ) as unknown as Rgb;
}
