/**
 * Every field and button has a name in the source (WCAG 1.3.1, 3.3.2, 4.1.2), in each of the
 * four trees. A placeholder is not one: it goes away when somebody types.
 *
 * It reads the JSX and not a rendered page, so that what stands behind a dialog, a menu or a
 * permission is looked at too. `unnamed()` in ./names.ts looks at the rendered page.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const src = path.resolve(import.meta.dirname, "..");
const filesIn = (dir: string): string[] =>
  readdirSync(path.join(src, dir), { withFileTypes: true }).flatMap((entry) => {
    const at = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : filesIn(at);
    return at.endsWith(".tsx") ? [at] : [];
  });

const TREES: Record<string, RegExp> = {
  portal: /^(app\/portal|components\/portal|components\/shell\/client-portal)/,
  guest: /^(app\/share|components\/guest|components\/shell\/guest)/,
  platform: /^(app\/admin|components\/platform|components\/shell\/platform)/,
};
const treeOf = (file: string) => Object.keys(TREES).find((tree) => TREES[tree]!.test(file)) ?? "staff";

const FIELD = /^(input|select|textarea|Input|Select|Textarea|Switch|Checkbox|SelectTrigger|InputOTP|InputGroupInput|video|audio|iframe)$/;
const PRESSED = /^(button|Button|FlatButton|MenuTrigger|InputGroupButton)$/;
/** They put their `label` on the control inside them, or are named by whoever uses them. */
const LABELS = /^(label|Label|Field|Labelled|FieldLabel)$/;
/** Primitives: the name comes in with the props. */
const PASSES_PROPS_ON = /^components\/ui\//;

const attributesOf = (open: ts.JsxOpeningLikeElement) => {
  const found = new Map<string, string>();
  for (const attribute of open.attributes.properties) {
    if (ts.isJsxAttribute(attribute)) {
      found.set(attribute.name.getText(), attribute.initializer?.getText().replace(/^\{|\}$/g, "").replace(/^"|"$/g, "") ?? "true");
    }
  }
  return found;
};

/** Whether words may come out of it: a text, or an expression, which is given the benefit of the doubt. */
const hasWords = (node: ts.JsxChild): boolean => {
  if (ts.isJsxText(node)) return node.text.trim() !== "";
  if (ts.isJsxExpression(node)) return node.expression !== undefined && !/^[\w.?\s:]*<\w+Icon\b[^"]*$/.test(node.expression.getText());
  if (ts.isJsxSelfClosingElement(node)) return attributesOf(node).has("label");
  if (ts.isJsxElement(node) || ts.isJsxFragment(node)) return node.children.some(hasWords);
  return false;
};

export function unnamedIn(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const labelled = new Set([...text.matchAll(/htmlFor=(?:"([^"]+)"|\{([^}]+(?:\}[^}]*)??)\})/g)].map((m) => (m[1] ?? m[2])!.trim()));
  const found: string[] = [];
  const visit = (node: ts.Node, isLabelled: boolean) => {
    let inside = isLabelled;
    const open = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : undefined;
    if (open) {
      const tag = open.tagName.getText();
      const at = attributesOf(open);
      if (LABELS.test(tag)) inside = true;
      const isField = FIELD.test(tag);
      if (isField || PRESSED.test(tag)) {
        const spreads = open.attributes.properties.some(ts.isJsxSpreadAttribute);
        const isNamed =
          at.has("aria-label") ||
          at.has("aria-labelledby") ||
          at.get("type") === "hidden" ||
          (isField && inside) ||
          (isField && at.has("id") && labelled.has(at.get("id")!)) ||
          (!isField && ts.isJsxElement(node) && node.children.some(hasWords)) ||
          (spreads && PASSES_PROPS_ON.test(file));
        if (!isNamed) found.push(`${file}:${source.getLineAndCharacterOfPosition(open.getStart()).line + 1} <${tag}>`);
      }
    }
    ts.forEachChild(node, (child) => visit(child, inside));
  };
  visit(source, false);
  return found;
}

const files = ["app", "components"].flatMap(filesIn);

describe.each(["staff", "portal", "guest", "platform"])("the %s tree", (tree) => {
  const own = files.filter((file) => treeOf(file) === tree);

  it("is there to be looked at", () => expect(own.length).toBeGreaterThan(2));

  it("names every field and every button", () => {
    expect(own.flatMap((file) => unnamedIn(file, readFileSync(path.join(src, file), "utf8")))).toEqual([]);
  });
});

describe("what counts as a name", () => {
  const count = (jsx: string) => unnamedIn("x.tsx", `const x = (${jsx});`).length;

  it.each([
    ['<input placeholder="Search" />', 1],
    ['<div><label>Name</label><Input id="a" /></div>', 1],
    ["<button><XIcon /></button>", 1],
    ["<button>{open ? <XIcon /> : <MenuIcon />}</button>", 1],
    ["<video src={url} />", 1],
    ['<input aria-label="Search" />', 0],
    ['<div><label htmlFor="a">Name</label><Input id="a" /></div>', 0],
    ["<label>Name <input /></label>", 0],
    ['<Field label="Name">{(id) => <Input id={id} />}</Field>', 0],
    ["<button><XIcon /> Close</button>", 0],
    ["<button>{title}</button>", 0],
  ])("%s has %i without", (jsx, expected) => expect(count(jsx)).toBe(expected));
});
