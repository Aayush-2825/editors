/**
 * A screen reads only what the server lists in a `_perm`. Some actions are checked
 * there and never listed (`UNLISTED` in `@repo/authz`): a screen that reads one treats
 * everybody as refused, as the owner filter of raw footage once did. The names are read
 * from the authz source and every read from the web source, so a new one shows here.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(import.meta.dirname, "..");
const AUTHZ = path.resolve(SRC, "../../../packages/authz/src");

const parse = (file: string, text = readFileSync(file, "utf8")) =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX);

/** The `{ kind: ["action", ...] }` object a constant of the authz source is set to. */
function byKind(file: string, constant: string): Record<string, string[]> {
  let found: Record<string, string[]> | null = null;
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === constant) {
      let value = node.initializer;
      while (value && (ts.isAsExpression(value) || ts.isSatisfiesExpression(value))) value = value.expression;
      if (value && ts.isObjectLiteralExpression(value)) {
        found = Object.fromEntries(
          value.properties.filter(ts.isPropertyAssignment).map((property) => [
            (property.name as ts.Identifier).text,
            (property.initializer as ts.ArrayLiteralExpression).elements.map((element) => (element as ts.StringLiteral).text),
          ]),
        );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(path.join(AUTHZ, file)));
  if (!found) throw new Error(`${constant} is not in ${file}`);
  return found;
}

const ALL = byKind("actions.ts", "RESOURCE_ACTIONS");
const UNLISTED = byKind("allowed-actions.ts", "UNLISTED");
const listed = new Set(Object.entries(ALL).flatMap(([kind, actions]) => actions.filter((action) => !UNLISTED[kind]?.includes(action))));
/** Listed for one kind and not for another: who may read it is written down below. */
const partly = new Set(Object.values(UNLISTED).flat().filter((action) => listed.has(action)));

/** Reads of a partly listed action, from a resource that does list it. */
const FROM_A_LISTING_KIND: Record<string, string[]> = {
  // Of a raw folder or file; of the project it reads `assign` (use-raw).
  "components/production/raw-section.tsx": ["assign_raw"],
  // Of a script or of a script's version, which both list it; of a video's version it is not listed.
  "components/scripts/script-notes.tsx": ["comment_internal"],
  // Of a storyboard, which lists it.
  "components/storyboards/board-page.tsx": ["comment_internal"],
};

/** Not in any resource's `_perm`, and put into one answer by its route. */
const ANSWERED_BY_A_ROUTE: Record<string, string[]> = {
  // `GET /projects/:projectId/storyboards` says it itself (apps/api routes/storyboards).
  "components/storyboards/board-list.tsx": ["create_storyboard"],
};

/** Functions of the web app that take an action's name. */
const READERS = new Set(["offers", "locked", "readOnly", "can", "all", "disabledCopy"]);

/** Every action name a file asks a `_perm` about, as written. */
function readsIn(file: ts.SourceFile) {
  const reads: string[] = [];
  const add = (node: ts.Node | undefined) => {
    if (node && ts.isStringLiteralLike(node) && /^[a-z]+(_[a-z]+)*$/.test(node.text)) reads.push(node.text);
  };
  const isPerm = (node: ts.Expression, member: "actions" | "denied") =>
    (ts.isPropertyAccessExpression(node) && node.name.text === member) || (ts.isIdentifier(node) && node.text === member);
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const called = node.expression;
      if (ts.isPropertyAccessExpression(called) && called.name.text === "includes") {
        if (isPerm(called.expression, "actions") || (ts.isIdentifier(called.expression) && called.expression.text === "can")) {
          add(node.arguments[0]);
        }
      } else if (ts.isIdentifier(called) && READERS.has(called.text)) node.arguments.forEach(add);
    } else if (ts.isPropertyAccessExpression(node) && isPerm(node.expression, "denied")) {
      reads.push(node.name.text);
    } else if (ts.isElementAccessExpression(node) && isPerm(node.expression, "denied")) {
      add(node.argumentExpression);
    } else if (ts.isJsxAttribute(node) && node.name.getText(file) === "action") {
      add(node.initializer);
    } else if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === "needs") {
      add(node.initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  // `readOnly` is also a word the reason map is asked with.
  return reads.filter((read) => read !== "read_only" && read !== "state");
}

const refused = (name: string, reads: string[]) =>
  reads.filter((read) => !ANSWERED_BY_A_ROUTE[name]?.includes(read) && (!listed.has(read) || (partly.has(read) && !FROM_A_LISTING_KIND[name]?.includes(read))));

const files = (folder: string): string[] =>
  readdirSync(folder).flatMap((entry) => {
    const at = path.join(folder, entry);
    if (statSync(at).isDirectory()) return entry === "__tests__" ? [] : files(at);
    return /\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry) ? [at] : [];
  });

describe("what a screen may read from a _perm", () => {
  it("knows which actions are never listed", () => {
    expect([...partly].sort()).toEqual(["assign_raw", "comment_internal"]);
    expect(listed.has("send_to_client")).toBe(false);
  });

  it("catches a read of an action that is not listed, however it is written", () => {
    const source = parse(
      "x.tsx",
      `perm.actions.includes("assign_raw"); offers(perm, "send_to_client"); perm.denied?.comment_internal;
       const a = <ActionButton action="send_to_client" />; const b = [{ needs: "make_tea" }];`,
    );
    expect(refused("x.tsx", readsIn(source)).sort()).toEqual(
      ["assign_raw", "comment_internal", "make_tea", "send_to_client", "send_to_client"],
    );
  });

  it("is kept by the board and the task panel for the kind each `_perm` is of, not only for some kind", () => {
    const kinds: Record<string, string> = {
      "components/tasks/task-board.tsx": "task",
      "components/tasks/board-rules.ts": "task",
      "components/tasks/task-inspector.tsx": "task",
      "components/tasks/task-files.tsx": "project",
    };
    for (const [name, kind] of Object.entries(kinds)) {
      const reads = readsIn(parse(path.join(SRC, name)));
      expect(reads.length, name).toBeGreaterThan(0);
      expect(reads.filter((read) => !ALL[kind]!.includes(read) || UNLISTED[kind]?.includes(read)), name).toEqual([]);
    }
  });

  it("is kept by every screen", () => {
    let seen = 0;
    const wrong = files(SRC).flatMap((file) => {
      const name = path.relative(SRC, file).replaceAll("\\", "/");
      const reads = readsIn(parse(file));
      seen += reads.length;
      return refused(name, reads).map((action) => `${name}: ${action}`);
    });
    expect(seen).toBeGreaterThan(50);
    expect(wrong).toEqual([]);
  });
});
