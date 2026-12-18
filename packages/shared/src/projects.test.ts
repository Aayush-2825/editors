import { describe, expect, it } from "vitest";
import {
  createProjectSchema,
  createTaskSchema,
  moveTaskSchema,
  taskListQuerySchema,
  updateTaskSchema,
} from "./projects.js";

describe("Phase 2 schemas", () => {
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
