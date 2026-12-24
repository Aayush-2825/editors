/**
 * Home's windows are calendar days of the workspace's zone, not spans of 24
 * hours: the clocks of London go back on Sunday 25 October 2026, a day of 25.
 */
import { eq, tasks, versions, workspaces } from "@repo/db/testing";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { handle } from "../test/fixtures.js";
import { as, ids, json, startReviewsHarness, stopHarness, world } from "../test/reviews-harness.js";

beforeAll(async () => {
  await startReviewsHarness();
  await handle.db.update(workspaces).set({ timeZone: "Europe/London" }).where(eq(workspaces.id, "a"));
}, 120_000);
afterAll(stopHarness);
// Only the clock the app reads; timers and the database keep their own.
afterEach(() => vi.useRealTimers());
const at = (instant: string) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(instant));
};

const section = async (type: string) => {
  const response = await as("editor", "GET", "/home");
  expect(response.statusCode, response.body).toBe(200);
  return json(response).widgets.find((widget: { type: string }) => widget.type === type).data;
};

describe("Home across a clock change", () => {
  it("counts due this week up to next Monday 00:00", async () => {
    const due = async (dueAt: string) => {
      const { taskId } = await world();
      await handle.db.update(tasks).set({ dueAt: new Date(dueAt), assigneeId: ids.editor }).where(eq(tasks.id, taskId));
      return taskId;
    };
    const sunday = await due("2026-10-25T23:30:00Z");
    const monday = await due("2026-10-26T00:30:00Z");
    at("2026-10-21T12:00:00Z");
    const listed = (await section("due_this_week")).tasks.map((task: { taskId: string }) => task.taskId);
    expect(listed).toContain(sunday);
    expect(listed).not.toContain(monday);
  });

  it("shows fourteen calendar days, each once", async () => {
    const { versionId } = await world();
    await handle.db.update(versions).set({ createdAt: new Date("2026-10-12T10:00:00Z") }).where(eq(versions.id, versionId));
    at("2026-10-25T23:30:00Z");
    const { days } = await section("upload_cadence");
    expect(days.map((day: { date: string }) => day.date)).toEqual(Array.from({ length: 14 }, (_, i) => `2026-10-${12 + i}`));
    expect(days[0].count).toBe(1);
  });
});
