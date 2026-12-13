import { describe, expect, it } from "vitest";
import {
  canManageProjectsAndWorkflow,
  canMutateTasks,
  canTransitionTaskCategory,
  createProjectSchema,
  createTaskSchema,
  moveTaskSchema,
  taskListQuerySchema,
  updateTaskSchema,
} from "./projects.js";

describe("Phase 2 RBAC transition guards & schemas", () => {
  it("blocks editor and scriptwriter from moving into or out of approved/delivered/archived", () => {
    for (const role of ["editor", "scriptwriter"] as const) {
      expect(canTransitionTaskCategory(role, "backlog", "in_progress")).toBe(true);
      expect(canTransitionTaskCategory(role, "in_progress", "in_review")).toBe(true);
      expect(canTransitionTaskCategory(role, "changes_requested", "in_progress")).toBe(true);

      expect(canTransitionTaskCategory(role, "in_review", "approved")).toBe(false);
      expect(canTransitionTaskCategory(role, "in_review", "delivered")).toBe(false);
      expect(canTransitionTaskCategory(role, "backlog", "archived")).toBe(false);
      expect(canTransitionTaskCategory(role, "approved", "in_progress")).toBe(false);
      expect(canTransitionTaskCategory(role, "delivered", "in_review")).toBe(false);
      expect(canTransitionTaskCategory(role, "archived", "backlog")).toBe(false);
    }
  });

  it("allows agency_owner, project_manager, and platform_admin to transition any category", () => {
    for (const role of ["agency_owner", "project_manager", "platform_admin"] as const) {
      expect(canTransitionTaskCategory(role, "in_review", "approved")).toBe(true);
      expect(canTransitionTaskCategory(role, "approved", "delivered")).toBe(true);
      expect(canTransitionTaskCategory(role, "delivered", "archived")).toBe(true);
      expect(canTransitionTaskCategory(role, "archived", "backlog")).toBe(true);
    }
    expect(canTransitionTaskCategory("editor", "in_review", "approved", true)).toBe(true);
  });

  it("blocks client_reviewer from mutating tasks or managing projects", () => {
    expect(canMutateTasks("client_reviewer")).toBe(false);
    expect(canManageProjectsAndWorkflow("client_reviewer")).toBe(false);
    expect(canTransitionTaskCategory("client_reviewer", "backlog", "in_progress")).toBe(false);
  });

  it("validates project, task, and query schemas", () => {
    const project = createProjectSchema.parse({
      name: "Q4 Brand Launch",
      status: "active",
      dueAt: "2026-12-31T18:00:00Z",
    });
    expect(project.name).toBe("Q4 Brand Launch");

    const task = createTaskSchema.parse({
      projectId: "proj-1",
      title: "Cut 60s hero reel",
      priority: "high",
    });
    expect(task.priority).toBe("high");

    const move = moveTaskSchema.parse({ statusId: "st-2", position: 3, expectedRowVersion: 4 });
    expect(move.expectedRowVersion).toBe(4);
    expect(moveTaskSchema.safeParse({ statusId: "st-2", position: 3 }).success).toBe(false);
    expect(updateTaskSchema.safeParse({ statusId: "st-2" }).success).toBe(false);
    expect(updateTaskSchema.safeParse({ statusId: "st-2", expectedRowVersion: 0 }).success).toBe(true);
    expect(updateTaskSchema.safeParse({ title: "Renamed" }).success).toBe(true);
    expect(move.position).toBe(3);

    const query = taskListQuerySchema.parse({ limit: "25" });
    expect(query.limit).toBe(25);
  });
});
