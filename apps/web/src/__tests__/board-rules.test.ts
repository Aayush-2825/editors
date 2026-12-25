/** What the board refuses by itself is what the task machine refuses: read from its source, as the web may not import it. */
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { REVIEW_LANES } from "@/components/tasks/board-rules";

const FILE = path.resolve(import.meta.dirname, "../../../../packages/domain/src/machines/task.ts");

/** The rows of the machine's table, each value as it is written. */
function transitions() {
  const rows: Record<string, string>[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node) && node.name.getText() === "transitions" && ts.isArrayLiteralExpression(node.initializer)) {
      for (const row of node.initializer.elements) {
        const cells = (row as ts.ObjectLiteralExpression).properties.filter(ts.isPropertyAssignment);
        rows.push(Object.fromEntries(cells.map((cell) => [cell.name.getText(), cell.initializer.getText().replace(/\s+/g, " ")])));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(FILE, readFileSync(FILE, "utf8"), ts.ScriptTarget.Latest, true));
  return rows;
}

describe("the board's own refusals", () => {
  const rows = transitions();
  const into = (lane: string) => rows.filter(({ to }) => to === `"${lane}"`);

  it("keep people out of the lanes that only the system fills", () => {
    const lanes = [...new Set(rows.map(({ to }) => to!.slice(1, -1)))];
    const systemOnly = lanes.filter((lane) => into(lane).every(({ actors }) => actors === '["system"]'));
    expect(systemOnly.sort()).toEqual([...REVIEW_LANES].sort());
  });

  it("read the one action that leads to delivered, to archived, and back from delivered", () => {
    expect(into("delivered")).toMatchObject([{ from: '"approved"', command: '"deliver"', actors: "MANAGERS" }]);
    expect(into("archived")).toMatchObject([{ command: '"archive"', actors: "MANAGERS" }]);
    const back = rows.filter(({ from, to }) => from!.includes('"delivered"') && to !== '"archived"');
    expect(back).toMatchObject([{ to: '"in_progress"', command: '"reopen"', actors: "MANAGERS", guard: "reasonGiven" }]);
  });
});
