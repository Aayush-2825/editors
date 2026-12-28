/** What the API says of a change (ARCHITECTURE §6.3): the kind and the projects, and nothing else. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { WorkspaceEvent } from "@repo/shared";
import { as, startReviewsHarnessWith, stopHarness, world } from "../test/reviews-harness.js";
import { broadcastResource } from "./lib/live-broadcast.js";

const published: WorkspaceEvent[] = [];
const said = async () => {
  // The hook runs after the response has gone.
  await new Promise((resolve) => setTimeout(resolve, 100));
  return published.splice(0);
};

beforeAll(() => startReviewsHarnessWith(undefined, { publishWorkspaceEvent: async (event) => void published.push(event) }), 90_000);
afterAll(stopHarness);
beforeEach(async () => void (await said()));

describe("the workspace-wide broadcast", () => {
  it("names the kind and the project of a change, by its path, its body or what was decided on", async () => {
    const made = await as("pm", "POST", "/tasks", { projectId: "project-a", title: "A new cut" });
    expect(made.statusCode).toBe(201);
    expect(await said()).toEqual([{ workspaceId: "a", projectIds: ["project-a"], resource: "tasks" }]);
    const w = await world();
    await said();
    const commented = await as("client", "POST", `/videos/versions/${w.versionId}/comments`, { frame: null, body: "Secret words" });
    expect(commented.statusCode).toBe(201);
    expect(await said()).toEqual([{ workspaceId: "a", projectIds: ["project-a"], resource: "videos" }]);
  });

  it("says nothing of a read, a refusal, chat or a mark of one's own", async () => {
    expect((await as("pm", "GET", "/tasks")).statusCode).toBe(200);
    expect((await as("editor2", "POST", "/tasks", { projectId: "project-a", title: "No" })).statusCode).toBeGreaterThanOrEqual(400);
    const channel = await as("pm", "POST", "/channels", { kind: "workspace", name: "quiet" });
    expect(channel.statusCode).toBe(201);
    expect((await as("pm", "POST", "/notifications/read-all")).statusCode).toBe(200);
    expect(await said()).toEqual([]);
  });

  it("reads the resource from the route", () => {
    const of = (method: string, path: string) => broadcastResource(method, `/api/v1/workspace/${path}`);
    expect(of("PATCH", "tasks/:taskId")).toBe("tasks");
    expect(of("POST", "portal/scripts/:scriptId/comments")).toBe("scripts");
    expect(of("POST", "portal/channels/:channelId/messages")).toBeNull();
    expect(of("POST", "uploads/:id/sign")).toBeNull();
    expect(of("GET", "tasks")).toBeNull();
    expect(broadcastResource("POST", "/api/v1/platform/workspaces")).toBeNull();
  });
});
