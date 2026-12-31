/** Chat keeps the app's shape: room under the top bar, control radius, one button (fix/ui-chrome). */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(path.resolve(import.meta.dirname, "../../app/chat/page.tsx"), "utf8");

describe("the chat page", () => {
  it("stands clear of the top bar", () => {
    expect(source).toMatch(/controls-regular grid gap-4 pt-4\b/);
  });

  it("rounds only its dots further than a control", () => {
    const rounded = source.split("\n").filter((line) => /\brounded-(md|lg|xl|2xl|full)\b/.test(line));
    expect(rounded.filter((line) => !/\bsize-(1\.5|2) rounded-full\b/.test(line))).toEqual([]);
  });

  it("reconnects with the app's own button", () => {
    expect(source).toMatch(/<FlatButton[^>]*onClick=\{reconnect\}/);
  });
});

describe("the chat page on a phone", () => {
  it("has conversation rows of 44px", () => {
    const rows = source.split("\n").filter((line) => /flex w-full items-center gap-2 rounded-control px-2\.5 py-1\.5/.test(line));
    expect(rows.length).toBe(3);
    for (const row of rows) expect(row).toContain("max-md:min-h-11");
  });
});
