/**
 * How a person likes to see a list (HUB-PLAN §2.1, MASTER P3-A2): their own
 * choices per list, never anything that names a project or a folder.
 */
import { eq, userViewPreferences, workspaces } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handle } from "../test/fixtures.js";
import { as, ids, json, startReviewsHarness, stopHarness, type Who } from "../test/reviews-harness.js";

beforeAll(async () => {
  await startReviewsHarness();
}, 90_000);
afterAll(stopHarness);

const url = (scope: string) => `/me/view-preferences/${scope}`;
const read = async (who: Who, scope: string) => {
  const response = await as(who, "GET", url(scope));
  expect(response.statusCode, response.body).toBe(200);
  return json(response);
};
const save = (who: Who, scope: string, prefs: object) => as(who, "PUT", url(scope), prefs);

describe("view preferences", () => {
  it("are empty until saved, then replaced as a whole, each list its own", async () => {
    expect(await read("editor", "tasks")).toEqual({ scope: "tasks", prefs: {} });
    expect((await save("editor", "tasks", { lens: "board", showDetails: true })).statusCode).toBe(200);
    expect((await save("editor", "tasks", { lens: "list" })).statusCode).toBe(200);
    expect(await read("editor", "tasks")).toEqual({ scope: "tasks", prefs: { lens: "list" } });
    expect(await read("editor", "raw")).toEqual({ scope: "raw", prefs: {} });
    expect((await save("editor", "tree", { collapsed: true })).statusCode).toBe(200);
  });

  it("are each person's own, clients included", async () => {
    expect((await save("client", "edited", { lens: "grid", sort: "name_asc", cardSize: "large" })).statusCode).toBe(200);
    expect(await read("client", "edited")).toEqual({ scope: "edited", prefs: { lens: "grid", sort: "name_asc", cardSize: "large" } });
    expect(await read("pm", "edited")).toEqual({ scope: "edited", prefs: {} });
    const rows = await handle.db.select().from(userViewPreferences).where(eq(userViewPreferences.userId, ids.client));
    expect(rows.map((row) => [row.workspaceId, row.scope])).toEqual([["a", "edited"]]);
  });

  it("refuse a key or a value the list does not have, and a list that does not exist", async () => {
    for (const [scope, prefs] of [
      ["tasks", { projectId: "project-a" }],
      ["tasks", { lens: "grid" }],
      ["tree", { lens: "list" }],
      ["raw", { sort: "size_desc" }],
    ] as const) {
      const response = await save("pm", scope, prefs);
      expect(response.statusCode, response.body).toBe(422);
      expect(json(response).code).toBe("INVALID_PREFERENCES");
    }
    expect((await as("pm", "GET", url("payouts"))).statusCode).toBe(400);
    expect((await read("pm", "tasks")).prefs).toEqual({});
  });

  it("keeps how wide a script is read, and no other width", async () => {
    expect(await read("editor", "scripts")).toEqual({ scope: "scripts", prefs: {} });
    expect((await save("editor", "scripts", { width: "two_column" })).statusCode).toBe(200);
    expect(await read("editor", "scripts")).toEqual({ scope: "scripts", prefs: { width: "two_column" } });
    for (const prefs of [{ width: "two-column" }, { width: "narrow" }, { width: "wide", lens: "grid" }]) {
      expect((await save("editor", "scripts", prefs)).statusCode, JSON.stringify(prefs)).toBe(422);
    }
  });

  it("can still be saved while the workspace is read-only", async () => {
    await handle.db.update(workspaces).set({ status: "read_only" }).where(eq(workspaces.id, "a"));
    try {
      expect((await save("client", "shares", { lens: "list" })).statusCode).toBe(200);
      expect((await read("client", "shares")).prefs).toEqual({ lens: "list" });
    } finally {
      await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
    }
  });
});
