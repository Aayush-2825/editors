/**
 * B2a (D11: suggest, never merge): initiating a new deliverable names the one it
 * probably belongs to. Only deliverables the caller may view and upload to are
 * candidates.
 */
import {
  deliverables,
  eq,
  generateId,
  projects,
  tasks,
  uploadReservations,
  uploadSessions,
  versions,
  workspaces,
} from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { analyzeTestDatabase, handle } from "../test/fixtures.js";
import { as, ids, json, startReviewsHarness, stopHarness, type Who } from "../test/reviews-harness.js";

const HASH = "a".repeat(64);
let queries = 0;
let restoreCounter = () => {};

beforeAll(async () => {
  await startReviewsHarness();
  const proto = (handle.pool as unknown as { Client: { prototype: { query: (...args: unknown[]) => unknown } } }).Client
    .prototype;
  const original = proto.query;
  proto.query = function (this: unknown, ...args: unknown[]) {
    queries += 1;
    return original.apply(this, args);
  };
  restoreCounter = () => {
    proto.query = original;
  };
  const [ws] = await handle.db.select().from(workspaces).where(eq(workspaces.id, "a"));
  await handle.db
    .update(workspaces)
    .set({ planConfig: { ...ws!.planConfig, storageQuotaBytes: 10 ** 12 } })
    .where(eq(workspaces.id, "a"));
  await handle.db.insert(projects).values({ id: "project-a2", workspaceId: "a", name: "Other film" });
}, 90_000);
afterAll(async () => {
  restoreCounter();
  await stopHarness();
});

beforeEach(async () => {
  await handle.db.delete(uploadSessions).where(eq(uploadSessions.workspaceId, "a"));
  await handle.db.delete(uploadReservations).where(eq(uploadReservations.workspaceId, "a"));
  await handle.db.delete(deliverables).where(eq(deliverables.projectId, "project-a"));
  await handle.db.delete(deliverables).where(eq(deliverables.projectId, "project-a2"));
});

/** A deliverable with `numbers.length` ready versions; `hashAt` gives one of them the known hash. */
async function existing(
  name: string,
  options: {
    projectId?: string;
    numbers?: number[];
    hashAt?: number;
    trashedAt?: number;
    taskId?: string;
    set?: object;
  } = {},
) {
  const id = generateId();
  await handle.db.insert(deliverables).values({
    id,
    workspaceId: "a",
    projectId: options.projectId ?? "project-a",
    taskId: options.taskId ?? null,
    name,
    createdById: ids.pm,
    ...options.set,
  });
  for (const versionNumber of options.numbers ?? [1]) {
    await handle.db.insert(versions).values({
      id: generateId(),
      workspaceId: "a",
      deliverableId: id,
      versionNumber,
      originalKey: `a/${id}-${versionNumber}.mp4`,
      uploadedBy: ids.pm,
      processingStatus: options.trashedAt === versionNumber ? "trashed" : "ready",
      contentSha256Partial: options.hashAt === versionNumber ? HASH : null,
    });
  }
  return id;
}

const initiate = (who: Who, name: string, extra: object = {}) =>
  as(who, "POST", "/uploads", {
    intent: "new_deliverable",
    projectId: "project-a",
    newDeliverableName: name,
    fileName: `${name}.mp4`,
    size: 1024,
    mime: "video/mp4",
    ...extra,
  });

async function suggestion(who: Who, name: string, extra: object = {}) {
  const response = await initiate(who, name, extra);
  expect(response.statusCode, response.body).toBe(201);
  return json(response).duplicateSuggestion;
}

describe("duplicate suggestion on initiate", () => {
  it("names the deliverable with the same name, and the number the file would take", async () => {
    const id = await existing("Launch teaser v1", { numbers: [1, 2] });
    expect(await suggestion("pm", "launch_teaser_final")).toEqual({
      deliverableId: id,
      name: "Launch teaser v1",
      nextVersionNumber: 3,
      match: "name",
      matchedVersionNumber: null,
    });
  });

  it("prefers the same file over the same name, and says which version it is", async () => {
    await existing("Launch teaser");
    const same = await existing("Founder interview", { numbers: [1, 2, 3], hashAt: 2 });
    expect(await suggestion("pm", "Launch teaser", { partialHash: HASH })).toEqual({
      deliverableId: same,
      name: "Founder interview",
      nextVersionNumber: 4,
      match: "content",
      matchedVersionNumber: 2,
    });
  });

  it("does not match the bytes of a trashed version, and still skips its number", async () => {
    await existing("Founder interview", { numbers: [1, 2], hashAt: 2, trashedAt: 2 });
    expect(await suggestion("pm", "Behind the scenes", { partialHash: HASH })).toBeNull();
    expect(await suggestion("pm", "Founder interview", { partialHash: HASH })).toMatchObject({
      match: "name",
      matchedVersionNumber: null,
      nextVersionNumber: 3,
    });
  });

  it("says nothing for different numbers, different names or an unrelated hash", async () => {
    await existing("Reel 1");
    await existing("Founder interview", { hashAt: 1 });
    expect(await suggestion("pm", "Reel 2")).toBeNull();
    expect(await suggestion("pm", "Behind the scenes", { partialHash: "b".repeat(64) })).toBeNull();
  });

  it("leaves out archived, delivered, deleted and other projects' deliverables", async () => {
    await existing("Archived cut", { set: { isArchived: true }, hashAt: 1 });
    await existing("Delivered cut", { set: { status: "approved", deliveredAt: new Date() } });
    await existing("Deleted cut", { set: { deletedAt: new Date(), purgeAfter: new Date() } });
    await existing("Elsewhere cut", { projectId: "project-a2", hashAt: 1 });
    for (const name of ["Archived cut", "Delivered cut", "Deleted cut", "Elsewhere cut"]) {
      expect(await suggestion("pm", name, { partialHash: HASH }), name).toBeNull();
    }
  });

  it("tells a task-scoped editor no names: they cannot start a deliverable at all", async () => {
    const taskId = generateId();
    await handle.db.insert(tasks).values({
      id: taskId,
      workspaceId: "a",
      projectId: "project-a",
      statusId: "status-a-in_progress",
      assigneeId: ids.editor2,
      title: "Mine",
    });
    const secret = await existing("Secret client cut", { hashAt: 1 });
    const response = await initiate("editor2", "Secret client cut", { taskId, partialHash: HASH });
    expect(response.statusCode, response.body).toBe(403);
    expect(response.body).not.toContain(secret);
    expect(response.body).not.toContain("Secret client cut");
  });

  it("costs the same queries with 1 deliverable and with 50", async () => {
    const cost = async () => {
      queries = 0;
      const response = await initiate("pm", "Cut number one");
      const count = queries;
      expect(response.statusCode, response.body).toBe(201);
      return { count, found: json(response).duplicateSuggestion };
    };
    await existing("Cut number one");
    await analyzeTestDatabase();
    const one = await cost();
    for (let i = 0; i < 49; i += 1) await existing(`Another film ${i}`);
    await analyzeTestDatabase();
    const many = await cost();
    expect([one.found?.match, many.found?.match]).toEqual(["name", "name"]);
    expect(one.count).toBeGreaterThan(0);
    expect(many.count).toBe(one.count);
  }, 60_000);
});
