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

describe("on a phone", () => {
  it("keeps the project's tabs on one row", () => {
    const frame = source("production/project-frame.tsx");
    expect(frame).toContain('cn(TAB_STRIP, "max-md:flex-nowrap")');
  });

  it("gives chat's message field a row of its own", () => {
    const chat = readFileSync(path.resolve(import.meta.dirname, "../../app/chat/page.tsx"), "utf8");
    expect(chat).toContain('className="min-w-0 flex-1 max-md:order-first max-md:basis-full"');
    expect(chat).toContain('className="flex min-w-0 flex-1 gap-1 max-sm:basis-full sm:flex-initial"');
  });
});
