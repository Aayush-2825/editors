/**
 * What a client or a guest downloads: neither tree may reach the studio's own code
 * (MASTER §6, P2-B). Read from the files, so that a new import shows here.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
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

/** Every import that is still there when types are gone, wherever it stands, those made while running included. */
function importsIn(source: string) {
  const fixed: string[] = [];
  const lazy: string[] = [];
  const add = (list: string[], from: ts.Node | undefined) => {
    if (from && ts.isStringLiteralLike(from)) list.push(from.text);
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) add(fixed, node.moduleSpecifier);
    else if (ts.isExportDeclaration(node) && !node.isTypeOnly) add(fixed, node.moduleSpecifier);
    else if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) add(lazy, node.arguments[0]);
      else if (ts.isIdentifier(node.expression) && node.expression.text === "require") add(fixed, node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("file.tsx", source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX));
  return { fixed, lazy };
}

/** What the files lead to: files by their name below `src`, packages as they are written. */
function reach(start: string[], isLazyFollowed = true) {
  const seen = new Set<string>();
  const packages = new Set<string>();
  const left = [...start];
  for (let file = left.pop(); file; file = left.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const { fixed, lazy } = importsIn(readFileSync(file, "utf8"));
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
  /^components\/(chat|inbox|notifications|uploads|studio|hierarchy|projects|production|raw|video|tasks|team|payouts|scripts|share|dashboard|home|settings|deleted)\//,
  /^components\/shell\/(app-shell|rail|sidebar|bottom-tab-bar|context-panel|platform-shell|index)\./,
  /^components\/review\/(version-page|review-queue|send-to-client|deliver-actions|request-review|people-picker|versions-section|details-section)\./,
  /^lib\/(nav-registry|use-studio-only|use-view-preference|upload-queue|video-upload|raw-download|raw-links|raw-retry|disk-paths|pick-directory)\./,
];
const staffOnly = (list: string[]) => list.filter((file) => STAFF.some((pattern) => pattern.test(file)));

const tree = (folder: string) => files(path.join(SRC, "app", folder));
const ROOT = path.join(SRC, "app/layout.tsx");

describe("reading the imports of a file", () => {
  const P = "@/components/providers";
  it.each([
    ["after another statement", `export const _x = 1; export { StaffProviders } from "${P}";`],
    ["import, after another statement", `const x = 1; import { StaffProviders } from "${P}";`],
    ["for its effects", `"use client"; import "${P}";`],
    ["everything, over lines", `export *\n  from "${P}";`],
    ["a name and a type", `import { type Props, StaffProviders } from "${P}";`],
    ["required", `const { StaffProviders } = require("${P}");`],
    ["required, inside a function", `function load() { return require('${P}'); }`],
  ])("finds one %s", (_name, source) => {
    expect(importsIn(source)).toEqual({ fixed: [P], lazy: [] });
  });

  it("keeps apart what is loaded while running, and leaves out types, comments and words", () => {
    expect(importsIn(`const load = () => import("${P}");`)).toEqual({ fixed: [], lazy: [P] });
    const nothing = [
      `import type { Props } from "${P}";`,
      `export type { Props } from "${P}";`,
      `// import "${P}";`,
      `/* require("${P}") */`,
      `const words = 'import "${P}"';`,
    ];
    for (const source of nothing) expect(importsIn(source)).toEqual({ fixed: [], lazy: [] });
  });
});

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
