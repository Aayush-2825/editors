import { Linter } from "eslint";
import { describe, expect, it } from "vitest";
import { designRestrictions } from "../../../eslint/design-rules.mjs";

const linter = new Linter();
const config = [
  {
    languageOptions: { ecmaVersion: 2022 as const, sourceType: "module" as const },
    rules: { "no-restricted-syntax": ["error", ...designRestrictions] as never },
  },
];

const messages = (code: string) =>
  linter.verify(code, config, "x.js").map((m) => m.message);

describe("design lint rules (DESIGN_SYSTEM section 9)", () => {
  it.each([
    ['const c = "#fa4a1d";', "hex"],
    ['const c = "#FFF";', "short hex"],
    ['const c = "#ffffff80";', "alpha hex"],
    ['const c = "bg-[#141417] p-4";', "arbitrary colour"],
    ['const c = "w-[37px]";', "arbitrary size"],
    ['const c = "md:grid-cols-[1fr_auto]";', "arbitrary with variant"],
    ['const c = "text-[11px]";', "arbitrary text size"],
    ["const c = `p-4 bg-[#000]`;", "template literal"],
    ['const c = "rgb(0 0 0)";', "rgb"],
    ['const c = "rgba(0,0,0,.5)";', "rgba"],
    ['const c = "hsl(10 10% 10%)";', "hsl"],
    ['const c = "oklch(0.5 0.1 20)";', "oklch"],
  ])("rejects %s (%s)", (code) => {
    expect(messages(code).length).toBeGreaterThan(0);
  });

  it.each([
    'const c = "bg-surface text-fg-secondary border-control";',
    'const c = "data-[state=open]:bg-selected aria-[invalid=true]:border-status-urgent";',
    'const c = "rounded-bento p-5 h-topbar w-rail";',
    'const a = "&#39;"; const b = "/#section";',
    'const c = "https://example.com/page#add";',
    'const c = "Order #1042";',
    'const c = "[&>svg]:size-4 has-[>svg]:px-2";',
  ])("accepts %s", (code) => {
    expect(messages(code)).toEqual([]);
  });
});
