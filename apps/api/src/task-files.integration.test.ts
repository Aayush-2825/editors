/** A task's attachments (HUB-PLAN §2.5): the project's files that name the task. */
import { generateId, projectFiles } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handle } from "../test/fixtures.js";
import { as, ids, json, startReviewsHarness, stopHarness } from "../test/reviews-harness.js";

let task = "";
const attached: string[] = [];

beforeAll(async () => {
  await startReviewsHarness();
  const created = await as("pm", "POST", "/tasks", { projectId: "project-a", title: "With files" });
  expect(created.statusCode, created.body).toBeLessThan(300);
  task = json(created).task.id;
  for (const [index, taskId] of [task, null, task].entries()) {
    const id = generateId();
    await handle.db.insert(projectFiles).values({
      id,
      workspaceId: "a",
      projectId: "project-a",
      taskId,
      name: `file-${index}`,
      kind: "raw",
      mimeType: "video/mp4",
      sizeBytes: 1,
      objectKey: `a/files/${id}`,
      uploadedBy: ids.pm,
      createdAt: new Date(Date.UTC(2026, 0, 1 + index)),
    });
    if (taskId) attached.unshift(id);
  }
}, 90_000);
afterAll(stopHarness);

const list = (query: string, project = "project-a") => as("editor", "GET", `/projects/${project}/files?${query}`);

describe("a task's files", () => {
  it("are listed on their own, paged", async () => {
    const first = json(await list(`taskId=${task}&limit=1`));
    const next = json(await list(`taskId=${task}&limit=1&cursor=${first.nextCursor}`));
    expect([...first.files, ...next.files].map((file: { id: string }) => file.id)).toEqual(attached);
    expect(next.nextCursor).toBeNull();
    expect((await list(`limit=1&cursor=${first.nextCursor}`)).statusCode).toBe(400);
  });

  it("are none for a task that is not of the project, and hidden from whoever is not on it", async () => {
    // A real task with a real file, in another project: `taskId` narrows the project's list, never replaces it.
    const made = await as("pm", "POST", "/projects", { name: "Elsewhere" });
    expect(made.statusCode, made.body).toBeLessThan(300);
    const projectId: string = json(made).project.id;
    const other = await as("pm", "POST", "/tasks", { projectId, title: "Not of project-a" });
    expect(other.statusCode, other.body).toBeLessThan(300);
    const otherTask: string = json(other).task.id;
    const id = generateId();
    await handle.db.insert(projectFiles).values({
      id,
      workspaceId: "a",
      projectId,
      taskId: otherTask,
      name: "elsewhere",
      kind: "raw",
      mimeType: "video/mp4",
      sizeBytes: 1,
      objectKey: `a/files/${id}`,
      uploadedBy: ids.pm,
    });
    expect(json(await list(`taskId=${otherTask}`)).files).toEqual([]);
    expect(json(await as("pm", "GET", `/projects/${projectId}/files?taskId=${otherTask}`)).files).toHaveLength(1);
    expect(json(await list("taskId=nothing")).files).toEqual([]);
    const outsider = await as("editor2", "GET", `/projects/project-a/files?taskId=${task}`);
    expect(outsider.statusCode).toBe(404);
  });
});
