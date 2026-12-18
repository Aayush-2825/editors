import { describe, expect, it } from "vitest";
import { SYSTEM_ACTOR, userActor } from "../actors.js";
import { InvalidTransitionError, SystemTransitionError } from "../errors.js";
import {
  MANAGER_ONLY_SAME_CATEGORY,
  TASK_CATEGORIES,
  assertSameCategoryMove,
  chooseStatusRow,
  recomputeTaskStatus,
  taskMachine,
  type RecomputeDeliverable,
  type TaskCategory,
} from "./task.js";
import { VERSION_REVIEW_STATUSES, type VersionReviewStatus } from "./version-review.js";

const open = (): RecomputeDeliverable => ({
  hasOpenRequest: true,
  currentVersionReviewStatus: "in_review",
});
const at = (status: VersionReviewStatus | null): RecomputeDeliverable => ({
  hasOpenRequest: false,
  currentVersionReviewStatus: status,
});

const pm = userActor("pm-1", ["pm"]);
const assignee = userActor("editor-1", ["assignee"]);

describe("recomputeTaskStatus", () => {
  it("never touches backlog, delivered or archived", () => {
    for (const category of ["backlog", "delivered", "archived"] as const) {
      for (const deliverables of [[open()], [at("approved")], [at("draft")]]) {
        expect(recomputeTaskStatus({ category, deliverables })).toBeNull();
      }
    }
  });

  it("rule 1: no deliverables leaves the task unchanged", () => {
    for (const category of TASK_CATEGORIES) {
      expect(recomputeTaskStatus({ category, deliverables: [] })).toBeNull();
    }
  });

  it("rule 2: an open request moves the task to in_review", () => {
    expect(
      recomputeTaskStatus({ category: "in_progress", deliverables: [at("approved"), open()] }),
    ).toEqual({ to: "in_review", command: "open_review" });
    expect(recomputeTaskStatus({ category: "changes_requested", deliverables: [open()] })).toEqual({
      to: "in_review",
      command: "open_review",
    });
    expect(recomputeTaskStatus({ category: "in_review", deliverables: [open()] })).toBeNull();
  });

  it("rule 3: every current version approved moves the task to approved", () => {
    for (const category of ["in_progress", "in_review", "changes_requested"] as const) {
      expect(
        recomputeTaskStatus({ category, deliverables: [at("approved"), at("approved")] }),
      ).toEqual({ to: "approved", command: "approve" });
    }
    expect(recomputeTaskStatus({ category: "approved", deliverables: [at("approved")] })).toBeNull();
  });

  it("rule 4: in_review or approved without an open request or full approval goes back to in_progress", () => {
    for (const category of ["in_review", "approved"] as const) {
      expect(
        recomputeTaskStatus({ category, deliverables: [at("approved"), at("draft")] }),
      ).toEqual({ to: "in_progress", command: "return_to_progress" });
    }
    expect(recomputeTaskStatus({ category: "approved", deliverables: [at(null)] })).toEqual({
      to: "in_progress",
      command: "return_to_progress",
    });
  });

  it("rule 5: otherwise the task is unchanged, so a manual move out of changes_requested stands", () => {
    expect(
      recomputeTaskStatus({ category: "in_progress", deliverables: [at("changes_requested")] }),
    ).toBeNull();
    expect(
      recomputeTaskStatus({ category: "changes_requested", deliverables: [at("changes_requested")] }),
    ).toBeNull();
    expect(
      recomputeTaskStatus({ category: "in_progress", deliverables: [at("internal_approved")] }),
    ).toBeNull();
  });

  it("never produces changes_requested, and every result is a system move in the table", () => {
    const statuses: (VersionReviewStatus | null)[] = [null, ...VERSION_REVIEW_STATUSES];
    for (const category of TASK_CATEGORIES) {
      for (const first of statuses) {
        for (const second of statuses) {
          for (const openRequest of [false, true]) {
            const deliverables = [
              at(first),
              { hasOpenRequest: openRequest, currentVersionReviewStatus: second },
            ];
            const result = recomputeTaskStatus({ category, deliverables });
            if (!result) continue;
            expect(result.to).not.toBe("changes_requested");
            const moved = taskMachine.transition({
              from: category,
              command: result.command,
              actor: SYSTEM_ACTOR,
              context: { otherOpenRequests: 0 },
            });
            expect(moved.to).toBe(result.to);
          }
        }
      }
    }
  });
});

describe("chooseStatusRow", () => {
  const statuses = [
    { id: "s-review-b", category: "in_review" as TaskCategory, position: 4 },
    { id: "s-review-a", category: "in_review" as TaskCategory, position: 3 },
    { id: "s-review-c", category: "in_review" as TaskCategory, position: 3 },
    { id: "s-progress", category: "in_progress" as TaskCategory, position: 1 },
  ];

  it("keeps the current row when the task is already in the target category", () => {
    expect(
      chooseStatusRow({ statusId: "s-review-b", category: "in_review" }, "in_review", statuses),
    ).toBe("s-review-b");
  });

  it("picks the lowest position in the target category, ties by id", () => {
    expect(
      chooseStatusRow({ statusId: "s-progress", category: "in_progress" }, "in_review", statuses),
    ).toBe("s-review-a");
  });

  it("returns null when the workflow has no status in that category", () => {
    expect(
      chooseStatusRow({ statusId: "s-progress", category: "in_progress" }, "delivered", statuses),
    ).toBeNull();
  });
});

describe("task guards and flows", () => {
  it("dragging into in_review asks for the request-review flow", () => {
    const attempt = () =>
      taskMachine.transition({ from: "in_progress", command: "open_review", actor: assignee });
    expect(attempt).toThrow(SystemTransitionError);
    try {
      attempt();
    } catch (error) {
      expect((error as SystemTransitionError).flow).toBe("request_review");
      expect((error as SystemTransitionError).allowed).toEqual([]);
    }
  });

  it("a person cannot move a task to approved", () => {
    expect(() =>
      taskMachine.transition({ from: "in_review", command: "approve", actor: pm }),
    ).toThrow(SystemTransitionError);
  });

  it("request completion sets changes_requested only when no other request is open", () => {
    const run = (otherOpenRequests?: number) =>
      taskMachine.transition({
        from: "in_review",
        command: "request_changes",
        actor: SYSTEM_ACTOR,
        context: otherOpenRequests === undefined ? undefined : { otherOpenRequests },
      });
    expect(run(0).to).toBe("changes_requested");
    expect(run).toThrow(expect.objectContaining({ reason: "open_request_count_required" }));
    expect(() => run(1)).toThrow(expect.objectContaining({ reason: "another_request_open" }));
  });

  it("reopen needs a reason and is audited", () => {
    expect(() =>
      taskMachine.transition({ from: "delivered", command: "reopen", actor: pm, context: { reason: "  " } }),
    ).toThrow(expect.objectContaining({ reason: "reason_required" }));
    const result = taskMachine.transition({
      from: "delivered",
      command: "reopen",
      actor: pm,
      context: { reason: "Client found a typo" },
    });
    expect(result).toMatchObject({ to: "in_progress", effects: ["audit"] });
  });

  it("an archived task is restored to backlog by a PM or owner, audited", () => {
    expect(taskMachine.allowedCommands("archived", pm)).toEqual(["restore"]);
    expect(taskMachine.allowedCommands("archived", assignee)).toEqual([]);
    expect(taskMachine.transition({ from: "archived", command: "restore", actor: pm })).toMatchObject({
      to: "backlog",
      effects: ["audit"],
    });
    expect(() =>
      taskMachine.transition({ from: "archived", command: "restore", actor: assignee }),
    ).toThrow(InvalidTransitionError);
  });

  it("the assignee may resume after changes were requested; a PM may also deliver", () => {
    expect(taskMachine.allowedCommands("changes_requested", assignee)).toEqual(["resume"]);
    expect(taskMachine.allowedCommands("approved", pm)).toEqual(["archive", "deliver"]);
  });
});

describe("assertSameCategoryMove", () => {
  const actors = {
    owner: userActor("o", ["owner"]),
    pm: userActor("p", ["pm"]),
    assignee: userActor("a", ["assignee"]),
    editor: userActor("e", []),
    platform_admin: userActor("x", ["platform_admin"]),
    system: SYSTEM_ACTOR,
  } as const;
  const managerOnly: readonly TaskCategory[] = ["in_review", "approved", "delivered", "archived"];

  it("pins the manager-only categories", () => {
    expect([...MANAGER_ONLY_SAME_CATEGORY].sort()).toEqual([...managerOnly].sort());
  });

  const cases = TASK_CATEGORIES.flatMap((category) =>
    Object.entries(actors).map(([name, actor]) => ({ category, name, actor })),
  );

  it.each(cases)("$category by $name", ({ category, name, actor }) => {
    const allowed = !managerOnly.includes(category) || name === "owner" || name === "pm";
    if (allowed) {
      expect(() => assertSameCategoryMove(category, actor)).not.toThrow();
      return;
    }
    try {
      assertSameCategoryMove(category, actor);
      expect.unreachable();
    } catch (caught) {
      expect(caught).toBeInstanceOf(InvalidTransitionError);
      expect(caught).not.toBeInstanceOf(SystemTransitionError);
      expect(caught).toMatchObject({
        code: "INVALID_TRANSITION",
        machine: "task",
        from: category,
        to: category,
        command: "move",
        reason: "actor_not_allowed",
        allowed: taskMachine.allowedCommands(category, actor),
      });
    }
  });
});
