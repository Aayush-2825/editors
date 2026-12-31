/** Controls that share a row share a height (fix/ui-chrome). */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const source = (file: string) => readFileSync(path.resolve(import.meta.dirname, "../../components", file), "utf8");

describe("a row of controls", () => {
  it("on Scripts is a filter bar, so its search is as high as its tabs", () => {
    expect(source("scripts/scripts-page.tsx")).toMatch(/<FilterBar[^>]*>\s*<SegmentedControl/);
  });

  it("in workspace search has a field as high as its button", () => {
    expect(source("ui/search-dialog.tsx")).toMatch(/<form className="controls-regular /);
  });
});
