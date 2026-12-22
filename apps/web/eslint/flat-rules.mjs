/**
 * DESIGN_SYSTEM.md section 12.6: no boxes in new code. `Card`, `Well`, the radii
 * tile, well, bento, lg and larger, and every shadow are errors.
 *
 * Files that had them before the rule are listed in `flat-baseline.json` with how
 * many they had. The list may only get shorter: a listed file that gains one fails,
 * a file that improves must have its number lowered (or its line removed), and
 * src/__tests__/design/flat-baseline.test.ts fails when a file is added.
 *
 * `rounded-full` is not covered: it is right for avatars, dots and count badges, and
 * a class name does not say which it is on. The review looks for pills.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const BOXES = new Set(["Card", "Well"]);
const START = "(?:^|[\\s:\"'`!])";
const LARGE = "(?:tile|well|bento|lg|xl|[2-9]xl)";
const RADIUS = new RegExp(
  `${START}rounded(?:-(?:[trblse]|tl|tr|bl|br|ss|se|es|ee))?-(?:${LARGE}|\\(--radius-${LARGE}\\))(?![\\w-])`,
  "g",
);
const SHADOW = new RegExp(`${START}(?:drop-|inset-)?shadow-[\\w([]`, "g");
const BARE_SHADOW = /(?:^|[\s:])shadow(?=$|[\s!])/g;
const CLASS_HELPERS = new Set(["cn", "cva", "clsx"]);

/** Whether a string is a class list for sure, so that the bare word `shadow` is a class. */
function inClassList(node) {
  for (let at = node.parent; at; at = at.parent) {
    if (at.type === "JSXAttribute") return /class(Name)?$/i.test(String(at.name.name));
    if (at.type === "CallExpression" && CLASS_HELPERS.has(at.callee.name)) return true;
  }
  return false;
}

export const noBoxedLayout = {
  meta: {
    type: "problem",
    schema: [
      {
        type: "object",
        properties: { baseline: { type: "object", additionalProperties: { type: "integer", minimum: 1 } } },
        additionalProperties: false,
      },
    ],
    messages: {
      component: "{{name}} is a box. Use SectionHeader, RowList or space (DESIGN_SYSTEM section 12).",
      radius: "Large radius. Layout has none; controls and floating layers use rounded-control.",
      shadow: "Shadow. Floating layers use bg-surface with a border-control edge or the scrim.",
      stale: "This file has {{found}} boxes and flat-baseline.json allows {{allowed}}. Lower the number, or remove the line at 0.",
    },
  },
  create(context) {
    const file = path.relative(appRoot, context.filename).replaceAll("\\", "/");
    const baseline = context.options[0]?.baseline ?? {};
    const allowed = Object.hasOwn(baseline, file) ? baseline[file] : 0;
    const found = [];

    const component = (node, name) => {
      if (BOXES.has(name)) found.push({ node, messageId: "component", data: { name } });
    };
    const text = (node, value) => {
      for (const _ of value.matchAll(RADIUS)) found.push({ node, messageId: "radius" });
      for (const _ of value.matchAll(SHADOW)) found.push({ node, messageId: "shadow" });
      if (inClassList(node)) {
        for (const _ of value.matchAll(BARE_SHADOW)) found.push({ node, messageId: "shadow" });
      }
    };

    return {
      ImportSpecifier: (node) => component(node, node.imported.name ?? node.imported.value),
      ImportDefaultSpecifier: (node) => component(node, node.local.name),
      ExportSpecifier(node) {
        if (node.parent.source) component(node, node.local.name ?? node.local.value);
      },
      JSXMemberExpression: (node) => component(node, node.property.name),
      Literal(node) {
        if (typeof node.value === "string") text(node, node.value);
      },
      TemplateElement: (node) => text(node, node.value.raw),
      "Program:exit"(program) {
        if (found.length > allowed) for (const problem of found) context.report(problem);
        else if (found.length < allowed) {
          context.report({ node: program, messageId: "stale", data: { found: found.length, allowed } });
        }
      },
    };
  },
};
