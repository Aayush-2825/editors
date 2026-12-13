/** The API takes a 0-based column index; these turn it into the stored key. */
import {
  createDb,
  createRepository,
  projects,
  resetDatabase,
  tasks,
  workflowStatuses,
  workspaces,
  type DbClientHandle,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { orderKeyAtEnd, orderKeyAtIndex } from "./order-keys.js";

const serverUrl =
  process.env.DATABASE_URL ??
  "postgresql://postgres:postgres_dev_password_change_me@localhost:5432/agency_workspace";
const testDbName = `codec_order_index_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const testDbUrl = (() => {
  const url = new URL(serverUrl);
  url.pathname = `/${testDbName}`;
  return url.toString();
})();

const admin = createDb(serverUrl, { max: 1 });
let handle: DbClientHandle;

beforeAll(async () => {
  await admin.pool.query(`CREATE DATABASE "${testDbName}"`);
  await resetDatabase(testDbUrl);
  handle = createDb(testDbUrl);
  const { db } = handle;
  await db.insert(workspaces).values({ id: "w", name: "W", slug: "w" });
  await db.insert(projects).values({ id: "p", workspaceId: "w", name: "P" });
  await db
    .insert(workflowStatuses)
    .values({ id: "s", workspaceId: "w", label: "Backlog", systemCategory: "backlog" });
  for (const [id, position] of [["x", "a0"], ["y", "a1"], ["z", "a2"]] as const) {
    await db
      .insert(tasks)
      .values({ id, workspaceId: "w", projectId: "p", statusId: "s", title: id, position });
  }
}, 60_000);

afterAll(async () => {
  await handle?.close();
  await admin.pool.query(`DROP DATABASE IF EXISTS "${testDbName}" WITH (FORCE)`);
  await admin.close();
});

const repo = () => createRepository(handle.db).systemScope("w", "order key test");
const atIndex = (taskId: string, index: number, current?: string) =>
  orderKeyAtIndex(repo(), { statusId: "s", taskId, index, current });

describe("task order keys from a column index", () => {
  it("places a task before, between and after its neighbours", async () => {
    expect(await atIndex("z", 0) < "a0").toBe(true);
    const middle = await atIndex("z", 1);
    expect(middle > "a0" && middle < "a1").toBe(true);
    expect(await atIndex("x", 2) > "a2").toBe(true);
    expect(await atIndex("x", 99)).toBe("a3");
  });

  it("keeps the key of a task already at that index", async () => {
    expect(await atIndex("y", 1, "a1")).toBe("a1");
  });

  it("appends after the last key", async () => {
    expect(await orderKeyAtEnd(repo(), "s")).toBe("a3");
  });
});
