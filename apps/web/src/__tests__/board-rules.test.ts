/** What the board refuses by itself is what the task machine refuses: read from its source, as the web may not import it. */
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { WORKFLOW_SYSTEM_CATEGORIES } from "@repo/shared";
import { REVIEW_LANES, SET_BY_REVIEW } from "@/components/projects/task-move-errors";
import { refusalOf } from "@/components/tasks/board-rules";
import type { WorkflowStatusRow, WorkspaceTaskRow } from "@/lib/api-client";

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

  /** Every action that the server lists for a task: what is refused all the same, nobody can do. */
  const ALL = ["view", "update", "delete", "deliver", "reopen", "archive", "assign"];
  const refused = (from: string, to: string) =>
    refusalOf({ systemCategory: from, _perm: { actions: ALL } } as WorkspaceTaskRow, { systemCategory: to } as WorkflowStatusRow);
  const pairs = WORKFLOW_SYSTEM_CATEGORIES.flatMap((from) => WORKFLOW_SYSTEM_CATEGORIES.map((to) => [from, to] as const));

  it.each(pairs)("take %s to %s as the machine does", (from, to) => {
    const byPeople = into(to).filter((row) => row.from!.includes(`"${from}"`) && row.actors !== '["system"]');
    const refusal = refused(from, to);
    // Two lanes of one category are no transition; who may do that is asked of the server.
    expect(refusal === null).toBe(from === to || byPeople.length > 0);
    // Only a lane of the review flow sends people to ask for a review.
    if (refusal) expect(refusal.drop === SET_BY_REVIEW).toBe(REVIEW_LANES.includes(to));
  });

  it("tell an editor who can bring an archived task back, not to do it", () => {
    const words = "A manager has to restore an archived task first.";
    expect(refused("archived", "in_progress")).toEqual({ lane: words, drop: words });
    expect(into("backlog")).toMatchObject([{ from: '"archived"', command: '"restore"', actors: "MANAGERS" }]);
  });

  it("read the one action that leads to delivered, to archived, and back from delivered", () => {
    expect(into("delivered")).toMatchObject([{ from: '"approved"', command: '"deliver"', actors: "MANAGERS" }]);
    expect(into("archived")).toMatchObject([{ command: '"archive"', actors: "MANAGERS" }]);
    const back = rows.filter(({ from, to }) => from!.includes('"delivered"') && to !== '"archived"');
    expect(back).toMatchObject([{ to: '"in_progress"', command: '"reopen"', actors: "MANAGERS", guard: "reasonGiven" }]);
  });
});
