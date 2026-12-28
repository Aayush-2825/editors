/**
 * Columns P3-A2 added for itself stay out of the responses that return a task or
 * a workspace: those shapes are frozen (MASTER §2).
 */
import { asc, eq, users, workflowStatuses, workspaces } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, handle } from "../test/fixtures.js";
import { as, cookies, HEADERS, ids, json, startReviewsHarness, stopHarness } from "../test/reviews-harness.js";

beforeAll(async () => {
  await startReviewsHarness();
  await handle.db.update(users).set({ isPlatformAdmin: true }).where(eq(users.id, ids.owner));
}, 90_000);
afterAll(stopHarness);

const clean = (response: { statusCode: number; body: string }, status = 200) => {
  expect(response.statusCode, response.body).toBe(status);
  expect(response.body).not.toMatch(/uploadSessionId|timeZone/);
};

describe("internal columns", () => {
  it("are in no response that returns a task", async () => {
    const statuses = await handle.db.select().from(workflowStatuses).where(eq(workflowStatuses.workspaceId, "a")).orderBy(asc(workflowStatuses.position));
    const created = await as("owner", "POST", "/tasks", { projectId: "project-a", title: "Wire" });
    clean(created, 201);
    const { id, rowVersion } = json(created).task;
    const patched = await as("owner", "PATCH", `/tasks/${id}`, { title: "Wired", expectedRowVersion: rowVersion });
    clean(patched);
    const moved = await as("owner", "PATCH", `/tasks/${id}`, { statusId: statuses[1]!.id, expectedRowVersion: json(patched).task.rowVersion });
    clean(moved);
    clean(await as("owner", "POST", `/tasks/${id}/transition`, { toStatusId: statuses[1]!.id, expectedRowVersion: json(moved).task.rowVersion }));
    clean(await as("owner", "GET", "/tasks"));
    clean(await as("owner", "GET", "/tasks/kanban"));
  });

  it("are in no response that returns a workspace", async () => {
    clean(await as("owner", "GET", "/current"));
    const platform = (method: "GET" | "PATCH", url: string, payload?: object) =>
      app.inject({ method, url: `/api/v1/platform/workspaces${url}`, headers: { ...HEADERS, cookie: cookies.owner! }, ...(payload ? { payload } : {}) });
    clean(await platform("GET", ""));
    const version = async () => (await handle.db.select().from(workspaces).where(eq(workspaces.id, "a")))[0]!.rowVersion;
    clean(await platform("PATCH", "/a/settings", { payoutsEnabled: false, expectedRowVersion: await version() }));
    clean(await platform("PATCH", "/a/status", { status: "suspended", reason: "a test", expectedRowVersion: await version() }));
  });
});
