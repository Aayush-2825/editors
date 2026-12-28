/**
 * The board's library stays where the board is: no portal, share view or other staff page may
 * lead to it. Read from the files, as `outside-trees.test.ts` does, which does not know of it.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(import.meta.dirname, "../../..");
const sources = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .map((file) => file.replaceAll("\\", "/"))
  .filter((file) => /\.(tsx?|css)$/.test(file) && !file.includes("__tests__") && !/\.test\.tsx?$/.test(file))
  .map((file) => ({ file, text: readFileSync(path.join(SRC, file), "utf8") }));
const having = (pattern: RegExp) => sources.filter(({ text }) => pattern.test(text)).map(({ file }) => file);

describe("the canvas library", () => {
  it("is imported by the board alone, its styles too", () => {
    expect(having(/["']@xyflow\/react/)).toEqual(["components/canvas/canvas-board.tsx"]);
  });

  it("is loaded only when a board is shown", () => {
    expect(having(/\/canvas-board["']/)).toEqual(["components/canvas/canvas-view.tsx"]);
    const view = sources.find(({ file }) => file === "components/canvas/canvas-view.tsx")!.text;
    expect(view).toMatch(/dynamic\(\(\) => import\("\.\/canvas-board"\)/);
    expect(view).not.toMatch(/^import (?!type).*canvas-board/m);
  });

  it("reaches the team's canvas only when its view is opened", () => {
    expect(having(/project-canvas\/project-canvas["']/)).toEqual(["components/production/project-page.tsx"]);
    const page = sources.find(({ file }) => file === "components/production/project-page.tsx")!.text;
    expect(page).toMatch(/dynamic\(\(\) => import\("@\/components\/project-canvas\/project-canvas"\)/);
    expect(page).not.toMatch(/^import (?!type).*project-canvas/m);
  });

  it("is reached from the dev route and the team's canvas, and its player from a linked clip", () => {
    const outside = having(/["'](@\/components|\.[^"']*)\/canvas(\/|["'])/).filter((file) => !file.startsWith("components/canvas/"));
    const allowed = /^(app\/dev\/|components\/project-canvas\/|components\/canvas-outside\/|components\/storyboards\/frame-links\.)/;
    expect(outside.filter((file) => !allowed.test(file))).toEqual([]);
    expect(outside).toContain("app/dev/canvas-spike/page.tsx");
  });
});

it("the canvas asks no server for anything", () => {
  const own = sources.filter(({ file }) => file.startsWith("components/canvas/") || file.startsWith("app/dev/"));
  expect(own.length).toBeGreaterThan(8);
  const calls = own.filter(({ text }) => /\bfetch\(|api-client|react-query|socket|XMLHttpRequest|sendBeacon|https?:\/\//.test(text));
  expect(calls.map(({ file }) => file)).toEqual([]);
});
