/**
 * What a client or a guest downloads: neither tree may reach the studio's own code
 * (MASTER §6, P2-B). Read from the files, so that a new import shows here.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(import.meta.dirname, "..");
const name = (file: string) => path.relative(SRC, file).replaceAll("\\", "/");

const files = (folder: string): string[] =>
  readdirSync(folder).flatMap((entry) => {
    const at = path.join(folder, entry);
    return statSync(at).isDirectory() ? files(at) : /\.tsx?$/.test(entry) ? [at] : [];
  });

function resolve(from: string, specifier: string): string | null {
  const base = specifier.startsWith("@/") ? path.join(SRC, specifier.slice(2)) : path.resolve(path.dirname(from), specifier);
  return [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")].find(
    (file) => existsSync(file) && statSync(file).isFile(),
  ) ?? null;
}

/** Every import that is still there when types are gone, those made while running included. */
function importsOf(file: string) {
  const text = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const fixed = [...text.matchAll(/^(?:import|export)\s+(?!type\b)(?:[^;"']*?\sfrom\s+)?["']([^"']+)["']/gm)];
  const lazy = [...text.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)];
  return { fixed: fixed.map((match) => match[1]!), lazy: lazy.map((match) => match[1]!) };
}

/** What the files lead to: files by their name below `src`, packages as they are written. */
function reach(start: string[], isLazyFollowed = true) {
  const seen = new Set<string>();
  const packages = new Set<string>();
  const left = [...start];
  for (let file = left.pop(); file; file = left.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const { fixed, lazy } = importsOf(file);
    for (const specifier of isLazyFollowed ? [...fixed, ...lazy] : fixed) {
      if (!/^(@\/|\.)/.test(specifier)) packages.add(specifier);
      else if (!/\.(css|json)$/.test(specifier)) {
        const found = resolve(file, specifier);
        if (!found) throw new Error(`${name(file)}: cannot find ${specifier}`);
        left.push(found);
      }
    }
  }
  return { files: [...seen].map(name), packages: [...packages] };
}

/** The studio's: its providers, its shell and frame, and what only its pages show. */
const STAFF = [
  /^components\/providers\.tsx$/,
  /^components\/(chat|notifications|uploads|studio|hierarchy|projects|production|raw|video|tasks|team|payouts|scripts|share|dashboard|home|settings)\//,
  /^components\/shell\/(app-shell|rail|sidebar|bottom-tab-bar|context-panel|platform-shell|index)\./,
  /^components\/review\/(version-page|review-queue|send-to-client|deliver-actions|request-review|people-picker|versions-section|details-section)\./,
  /^lib\/(nav-registry|use-studio-only|upload-queue|video-upload)\./,
];
const staffOnly = (list: string[]) => list.filter((file) => STAFF.some((pattern) => pattern.test(file)));

const tree = (folder: string) => files(path.join(SRC, "app", folder));
const ROOT = path.join(SRC, "app/layout.tsx");

describe.each(["portal", "share"])("the %s tree", (folder) => {
  it("reaches nothing of the studio", () => {
    const { files: reached, packages } = reach(tree(folder));
    expect(staffOnly(reached)).toEqual([]);
    expect(packages.filter((name) => name.startsWith("socket.io"))).toEqual([]);
    expect(reached.length).toBeGreaterThan(30);
  });

  it("has a layout with its shell", () => {
    const shell = folder === "portal" ? "client-portal-shell" : "guest-shell";
    const layouts = tree(folder).filter((file) => file.endsWith("layout.tsx"));
    expect(reach(layouts).files).toContain(`components/shell/${shell}.tsx`);
  });
});

describe("the root layout", () => {
  it("loads the studio's providers only when it needs them", () => {
    expect(staffOnly(reach([ROOT], false).files)).toEqual([]);
    expect(staffOnly(reach([ROOT]).files)).toContain("components/providers.tsx");
  });
});

it("finds the studio's code where it is", () => {
  const { files: reached, packages } = reach(tree("projects"));
  expect(staffOnly(reached)).toEqual(expect.arrayContaining(["components/studio/app-studio-frame.tsx", "components/review/version-page.tsx"]));
  expect(reach([path.join(SRC, "components/providers.tsx")]).packages).toContain("socket.io-client");
  expect(packages).toContain("react");
});
