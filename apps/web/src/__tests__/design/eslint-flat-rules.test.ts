import path from "node:path";
import { ESLint, Linter } from "eslint";
import { describe, expect, it } from "vitest";
import { noBoxedLayout } from "../../../eslint/flat-rules.mjs";

const root = path.resolve(import.meta.dirname, "../../..");
const linter = new Linter({ cwd: root });

/** Message ids for `code`, as if it were `file`, with `baseline` as the allowlist. */
const ids = (code: string, file = "src/new.jsx", baseline: Record<string, number> = {}) =>
  linter
    .verify(
      code,
      [
        {
          files: ["**/*.jsx"],
          languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
          plugins: { codec: { rules: { "no-boxed-layout": noBoxedLayout } } },
          rules: { "codec/no-boxed-layout": ["error", { baseline }] },
        },
      ],
      path.join(root, file),
    )
    .map((m) => m.messageId ?? m.message);

describe("no-boxed-layout (DESIGN_SYSTEM 12.6)", () => {
  it.each([
    ['import { Card } from "@/components/ui";', "component"],
    ['import { Well } from "@/components/ui/card";', "component"],
    ['import { Card as Box } from "@repo/ui";', "component"],
    ['export { Card } from "./card";', "component"],
    ['import * as UI from "@/components/ui"; const a = <UI.Card />;', "component"],
    ['const c = "rounded-tile";', "radius"],
    ['const c = "p-4 rounded-well";', "radius"],
    ['const c = "rounded-bento";', "radius"],
    ['const c = "rounded-lg";', "radius"],
    ['const c = "md:rounded-xl";', "radius"],
    ['const c = "rounded-2xl";', "radius"],
    ['const c = "rounded-t-3xl!";', "radius"],
    ['const c = "rounded-(--radius-bento)";', "radius"],
    ["const c = `p-2 rounded-lg`;", "radius"],
    ['const c = "shadow-md";', "shadow"],
    ['const c = "hover:shadow-xl";', "shadow"],
    ['const c = "shadow-(--shadow-card)";', "shadow"],
    ['const c = "drop-shadow-lg";', "shadow"],
    ['const a = <div className="p-2 shadow" />;', "shadow"],
  ])("rejects %s", (code, id) => {
    expect(ids(code)).toEqual([id]);
  });

  it.each([
    'const c = "rounded-control border border-control";',
    'const c = "rounded-full size-1.5";',
    'const c = "rounded-sm rounded-none";',
    'import { CreditCardIcon } from "lucide-react";',
    'import { DataTable, CardList } from "@/components/ui";',
    'const c = "Cast a shadow over the frame";',
    'import x from "./shadow-root";',
    'const c = "rounded-larger";',
  ])("accepts %s", (code) => {
    expect(ids(code)).toEqual([]);
  });

  it("counts every violation in one string", () => {
    expect(ids('const c = "rounded-lg hover:rounded-xl shadow-md";')).toEqual(["radius", "radius", "shadow"]);
  });
});

describe("the baseline", () => {
  const two = 'const a = "rounded-lg"; const b = "shadow-md";';

  it("allows a listed file exactly what it had", () => {
    expect(ids(two, "src/old.jsx", { "src/old.jsx": 2 })).toEqual([]);
  });

  it("reports a listed file that gained a violation", () => {
    expect(ids(two, "src/old.jsx", { "src/old.jsx": 1 })).toEqual(["radius", "shadow"]);
  });

  it("asks for a lower number when a listed file improved", () => {
    expect(ids(two, "src/old.jsx", { "src/old.jsx": 3 })).toEqual(["stale"]);
    expect(ids("const a = 1;", "src/old.jsx", { "src/old.jsx": 1 })).toEqual(["stale"]);
  });

  it("does not cover any other file", () => {
    expect(ids(two, "src/new.jsx", { "src/old.jsx": 2 })).toEqual(["radius", "shadow"]);
  });
});

describe("the app's own ESLint config", () => {
  const eslint = new ESLint({ cwd: root });
  const rulesHit = async (code: string, file: string) => {
    const [result] = await eslint.lintText(code, { filePath: path.join(root, file) });
    return result!.messages.filter((m) => m.ruleId === "codec/no-boxed-layout" && m.severity === 2).length;
  };

  it("fails a new screen for each ban, with TypeScript syntax", async () => {
    const code = [
      'import { Card, Well } from "@/components/ui";',
      "export const New = ({ a }: { a: string }) => (",
      '  <Card className="rounded-lg"><Well className="shadow-md">{a}</Well></Card>',
      ");",
    ].join("\n");
    expect(await rulesHit(code, "src/components/projects/a-new-screen.tsx")).toBe(4);
  }, 60_000);

  it("leaves tests and the marketing site alone", async () => {
    const code = 'export const c = "rounded-lg";';
    expect(await rulesHit(code, "src/__tests__/x.test.tsx")).toBe(0);
    expect(await rulesHit(code, "src/components/marketing/x.tsx")).toBe(0);
  }, 60_000);
});

describe("tonal panels (DESIGN_SYSTEM 12.8)", () => {
  const panel = 'import { TonalPanel } from "@/components/ui/tonal-panel";';

  it.each(["src/components/production/a.jsx", "src/components/tasks/a.jsx", "src/components/ui/a.jsx"])(
    "are allowed in %s",
    (file) => {
      expect(ids(`${panel} const c = "bg-object rounded-panel"; const a = <TonalPanel />;`, file)).toEqual([]);
    },
  );

  it.each([panel, 'const c = "p-2 bg-object";', 'const c = "rounded-panel";', 'const c = "md:rounded-t-panel";'])(
    "are refused elsewhere: %s",
    (code) => {
      expect(ids(code, "src/components/scripts/a.jsx")).toEqual(["place"]);
    },
  );

  it("never hold another, also through other elements", () => {
    const code = "const a = <TonalPanel><div><TonalPanel /></div></TonalPanel>;";
    expect(ids(code, "src/components/home/a.jsx")).toEqual(["nested"]);
    expect(ids("const a = <><TonalPanel /><TonalPanel /></>;", "src/components/home/a.jsx")).toEqual([]);
  });

  it.each(['const c = "backdrop-blur";', 'const c = "sm:backdrop-blur-md";'])("have no blur anywhere: %s", (code) => {
    expect(ids(code, "src/components/home/a.jsx")).toEqual(["blur"]);
  });
});
