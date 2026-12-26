/** Each route has a title of its own (WCAG 2.4.2): a tab, a bookmark and a screen reader tell pages apart by it. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const APP = resolve(import.meta.dirname, "../app");
/** Only sends the browser on, so nobody is ever on it. */
const REDIRECTS = ["billing/page.tsx"];

const pages = readdirSync(APP, { recursive: true, encoding: "utf8" })
  .map((file) => file.replaceAll("\\", "/"))
  .filter((file) => /(^|\/)page\.tsx$/.test(file) && !REDIRECTS.includes(file));

/** The title in a file's `metadata`: a string, or the `default` beside a template. */
function titleIn(file: string): string | null {
  if (!existsSync(file)) return null;
  const metadata = /export const metadata: Metadata = \{([\s\S]*?)\n?\};/.exec(readFileSync(file, "utf8"))?.[1] ?? "";
  return (/title:\s*"([^"]+)"/.exec(metadata) ?? /title:\s*\{[^}]*default:\s*"([^"]+)"/.exec(metadata))?.[1] ?? null;
}

/** The page's own title, or the nearest layout's below the root one, which is the same for all. */
function titleOf(page: string): string | null {
  const own = titleIn(join(APP, page));
  if (own) return own;
  for (let dir = dirname(join(APP, page)); relative(APP, dir) !== ""; dir = dirname(dir)) {
    const title = titleIn(join(dir, "layout.tsx"));
    if (title) return title;
  }
  return null;
}

describe("route titles", () => {
  it("finds the routes", () => expect(pages.length).toBeGreaterThan(35));

  it("gives every route one", () => {
    expect(pages.filter((page) => titleOf(page) === null)).toEqual([]);
  });

  it("gives no two routes the same one", () => {
    const titles = pages.map(titleOf).filter((title) => title !== null);
    expect(titles.filter((title, at) => titles.indexOf(title) !== at)).toEqual([]);
  });

  it("adds the product's name once, from the root", () => {
    expect(readFileSync(join(APP, "layout.tsx"), "utf8")).toContain('template: "%s | Codec Studio"');
    expect(pages.filter((page) => page !== "page.tsx" && titleOf(page)?.includes("Codec Studio"))).toEqual([]);
  });

  it("keeps the template for the routes below a layout that has a title", () => {
    const lost = pages.flatMap((page) => {
      const file = join(APP, dirname(page), "layout.tsx");
      const hasRoutesBelow = pages.some((other) => other !== page && other.startsWith(`${dirname(page)}/`));
      return page !== "page.tsx" && hasRoutesBelow && titleIn(file) && !readFileSync(file, "utf8").includes("template:") ? [page] : [];
    });
    expect(lost).toEqual([]);
  });

  it("names the page that stands in for the whole document", () => {
    expect(readFileSync(join(APP, "global-error.tsx"), "utf8")).toMatch(/<title>[^<]+<\/title>/);
  });
});
