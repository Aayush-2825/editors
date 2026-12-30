/**
 * DESIGN_SYSTEM.md section 12.6: no boxes in new code. `Card`, `Well`, the radii
 * tile, well, bento, lg and larger, and every shadow are errors.
 *
 * Files that had them before the rule are listed in `flat-baseline.json` with how
 * many they had. The list may only get shorter: a listed file that gains one fails,
 * a file that improves must have its number lowered (or its line removed), and
 * src/__tests__/design/flat-baseline.test.ts fails when a file is added.
 *
 * `rounded-full` is not covered: it is right for avatars and dots, and a class name
 * does not say what it is on. The review looks for pills.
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

/** Where the places of DESIGN_SYSTEM 12.8 live; `ui` holds the panel and the cards made of it. */
const PANEL_FOLDERS = [
  "home",
  "tasks",
  "settings",
  "portal",
  "review",
  "canvas",
  "project-canvas",
  "storyboards",
  "production",
  "ui",
].map((folder) => `src/components/${folder}/`);
const PANEL_CLASS = new RegExp(`${START}(?:bg-object|rounded(?:-[trbl]{1,2})?-panel)(?![\\w-])`);
const BLUR = new RegExp(`${START}backdrop-blur(?![\\w])`);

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
      shadow: "Shadow. What floats uses layer-floating, a drawer layer-drawer, with a border-control edge or the scrim.",
      stale: "This file has {{found}} boxes and flat-baseline.json allows {{allowed}}. Lower the number, or remove the line at 0.",
      place: "Tonal panels stand only where DESIGN_SYSTEM 12.8 names them.",
      nested: "A panel inside a panel: containers are one level deep (DESIGN_SYSTEM 12.8).",
      blur: "Backdrop blur. A panel is a flat tone and a hairline (DESIGN_SYSTEM 12.8).",
    },
  },
  create(context) {
    const file = path.relative(appRoot, context.filename).replaceAll("\\", "/");
    const baseline = context.options[0]?.baseline ?? {};
    const allowed = Object.hasOwn(baseline, file) ? baseline[file] : 0;
    const found = [];
    const mayPanel = PANEL_FOLDERS.some((folder) => file.startsWith(folder));
    // These have no baseline: no file had them.
    const panelRules = (node, value) => {
      if (BLUR.test(value)) context.report({ node, messageId: "blur" });
      if (!mayPanel && PANEL_CLASS.test(value)) context.report({ node, messageId: "place" });
    };

    const component = (node, name) => {
      if (BOXES.has(name)) found.push({ node, messageId: "component", data: { name } });
    };
    const text = (node, value) => {
      panelRules(node, value);
      const add = (pattern, messageId) => value.match(pattern)?.forEach(() => found.push({ node, messageId }));
      add(RADIUS, "radius");
      add(SHADOW, "shadow");
      if (inClassList(node)) add(BARE_SHADOW, "shadow");
    };

    return {
      ImportSpecifier(node) {
        const name = node.imported.name ?? node.imported.value;
        if (name === "TonalPanel" && !mayPanel) context.report({ node, messageId: "place" });
        component(node, name);
      },
      JSXOpeningElement(node) {
        if (node.name.name !== "TonalPanel") return;
        for (let at = node.parent.parent; at; at = at.parent) {
          if (at.type === "JSXElement" && at.openingElement.name.name === "TonalPanel") {
            context.report({ node, messageId: "nested" });
            return;
          }
        }
      },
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
