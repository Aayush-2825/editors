/**
 * Every response a client or guest can get, for a version that is in internal
 * review: no storage keys, no staff ids, no task data, no internal review state.
 */
import { createHash } from "node:crypto";
import {
  clientProjectAccess,
  comments,
  deliverables,
  eq,
  generateId,
  projectFiles,
  projects,
  rawAssignments,
  rawFolders,
  reviewDecisions,
  reviewRequestReviewers,
  reviewRequests,
  users,
  versions,
  workspaceMembers,
} from "@repo/db/testing";
import type { StorageClient } from "@repo/storage";
import type { LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { app, asOwnerA, handle, inviteUser, startHarnessWith, stopHarness } from "../test/fixtures.js";

const HIDDEN_FOLDER = "studio-only-folder";
let signed = 0;
/** Signed URLs that say nothing about the key they were signed for. */
const storage = {
  presignGetObject: async () => `https://signed.test/${++signed}`,
} as unknown as StorageClient;

const KEYS = {
  originalKey: "a/secret-original.mp4",
  posterKey: "workspaces/a/derived/version-a/p1/secret-poster.jpg",
  hlsMasterKey: "workspaces/a/derived/version-a/p1/secret-hls/master.m3u8",
  hlsPrefix: "workspaces/a/derived/version-a/p1/secret-hls",
};
const RAW_FOLDER = generateId();
const RAW_FILE = generateId();
const PLANNED = generateId();
let ownerId = "";
const requestId = generateId();
const seatId = generateId();
const decisionId = generateId();
const deciderId = generateId();
const secrets: string[] = [];
let clientCookie = "";

const cookieOf = (response: LightMyRequestResponse) =>
  [response.headers["set-cookie"] ?? []]
    .flat()
    .map((entry) => entry.split(";")[0])
    .join("; ");

async function signUp(name: string, email: string) {
  const { userId, cookie } = await inviteUser({ name, email });
  return { id: userId, cookie };
}

beforeAll(async () => {
  await startHarnessWith(undefined, storage);
  const { db } = handle;
  const client = await signUp("Nadia Client", "nadia@northstar.test");
  const editor = await signUp("Eli Editor", "eli@starship.test");
  clientCookie = client.cookie;

  await db.insert(workspaceMembers).values([
    {
      id: "member-client",
      workspaceId: "a",
      userId: client.id,
      role: "client_reviewer",
      employmentType: "client_contact",
      clientId: "client-a",
    },
    { id: "member-editor", workspaceId: "a", userId: editor.id, role: "editor" },
  ]);
  await db.update(projects).set({ clientId: "client-a" }).where(eq(projects.id, "project-a"));
  // Raw footage of the very project they are shown, given to the editor.
  await db.insert(rawFolders).values({ id: RAW_FOLDER, workspaceId: "a", projectId: "project-a", depth: 1, name: "studio-only-footage" });
  await db.insert(projectFiles).values({
    id: RAW_FILE,
    workspaceId: "a",
    projectId: "project-a",
    rawFolderId: RAW_FOLDER,
    name: "studio-only-clip.mov",
    kind: "raw",
    mimeType: "video/quicktime",
    sizeBytes: 1,
    objectKey: "workspaces/a/uploads/raw/secret-clip",
    uploadedBy: editor.id,
  });
  await db
    .insert(rawAssignments)
    .values({ id: generateId(), workspaceId: "a", projectId: "project-a", rawFolderId: RAW_FOLDER, memberId: "member-editor" });
  // A video planned in it, not cut yet (P1-A).
  await db.insert(deliverables).values({ id: PLANNED, workspaceId: "a", projectId: "project-a", name: "studio-only-plan", folderName: "studio-only-group" });
  secrets.push(PLANNED, "studio-only-plan", "studio-only-group", RAW_FOLDER, RAW_FILE, "studio-only-footage", "studio-only-clip", "secret-clip");
  await db.insert(clientProjectAccess).values({
    id: generateId(),
    workspaceId: "a",
    clientId: "client-a",
    memberId: "member-client",
    projectId: "project-a",
  });
  await db
    .update(versions)
    .set({ ...KEYS, processingStatus: "ready", reviewStatus: "in_review", clientDownloadEnabled: true })
    .where(eq(versions.id, "version-a"));
  await db.update(comments).set({ plainText: "studio-only-remark" }).where(eq(comments.id, "comment-a-internal"));
  // B2a: an internal reply under the client comment, a resolved internal note, and a client reply.
  const note = (id: string, audience: "client" | "internal", plainText: string, parentId: string | null) => ({
    id,
    workspaceId: "a",
    versionId: "version-a",
    authorUserId: editor.id,
    parentId,
    body: { type: "doc" },
    plainText,
    audience,
    resolvedAt: id === "comment-a-resolved" ? new Date() : null,
  });
  await db.insert(comments).values([
    note("comment-a-hidden-reply", "internal", "studio-only-reply", "comment-a-client"),
    note("comment-a-resolved", "internal", "studio-only-resolved", null),
    note("comment-a-client-reply", "client", "Shown reply", "comment-a-client"),
  ]);

  // Internal work in a folder of its own: its name and its existence stay inside the studio.
  await db.insert(deliverables).values({
    id: "asset-a-hidden",
    workspaceId: "a",
    projectId: "project-a",
    name: "studio-only-cut",
    folderName: HIDDEN_FOLDER,
  });
  await db.insert(versions).values({
    id: "version-a-hidden",
    workspaceId: "a",
    deliverableId: "asset-a-hidden",
    versionNumber: 1,
    originalKey: KEYS.originalKey,
    uploadedBy: editor.id,
    processingStatus: "ready",
  });

  // An open internal review with a reviewer seat.
  const [owner] = await db.select({ id: users.id }).from(users).where(eq(users.email, "maya@starship.test"));
  await db.insert(reviewRequests).values({
    id: requestId,
    workspaceId: "a",
    projectId: "project-a",
    deliverableId: "asset-a",
    versionId: "version-a",
    stage: "internal",
    statusBefore: "draft",
    requestedBy: owner!.id,
    message: "studio-only-brief",
  });
  await db
    .insert(reviewRequestReviewers)
    .values({ id: seatId, workspaceId: "a", requestId, userId: editor.id });
  // B3a: a decision with its reason, by someone who appears nowhere else.
  await db.insert(users).values({ id: deciderId, name: "Dana Decider", email: "dana@starship.test" });
  await db.insert(reviewDecisions).values({
    id: decisionId,
    workspaceId: "a",
    requestId,
    reviewerId: seatId,
    decision: "request_changes",
    reason: "studio-only-reason",
    decidedByKind: "member",
    decidedById: deciderId,
  });

  ownerId = owner!.id;
  secrets.push(
    ...Object.values(KEYS),
    "secret-",
    owner!.id,
    editor.id,
    "maya@starship.test",
    "eli@starship.test",
    "task-a",
    "Aurora rough cut",
    "status-a",
    "in_review",
    "internal",
    "studio-only",
    "comment-a-hidden-reply",
    "comment-a-resolved",
    "comment-a-internal",
    requestId,
    seatId,
    decisionId,
    deciderId,
    "Dana Decider",
    "decisions",
    createHash("sha256").update("token-a").digest("hex"),
  );
});

afterAll(stopHarness);

function expectClean(response: LightMyRequestResponse, status = 200) {
  expect(response.statusCode, response.body).toBe(status);
  for (const secret of secrets) expect(response.body).not.toContain(secret);
}

const asClient = (method: "GET" | "POST", url: string, payload?: object) =>
  app.inject({
    method,
    url: `/api/v1/workspace${url}`,
    headers: { cookie: clientCookie, "x-workspace-slug": "studio-a" },
    ...(payload ? { payload } : {}),
  });

describe("client responses", () => {
  it("portal", async () => {
    const response = await asClient("GET", "/portal");
    expectClean(response);
    expect(response.json()).toMatchObject({
      projects: [{ id: "project-a" }],
      deliverables: [{ id: "asset-a" }],
      versions: [{ id: "version-a", posterUrl: expect.stringContaining("https://signed.test/") }],
    });
  });

  it("portal asks the database as often for five videos as for one", async () => {
    const count = async () => {
      const spy = vi.spyOn(handle.pool, "query");
      const response = await asClient("GET", "/portal");
      const calls = spy.mock.calls.length;
      spy.mockRestore();
      expect(response.statusCode).toBe(200);
      return { calls, shown: (response.json() as { versions: unknown[] }).versions.length };
    };
    const one = await count();
    const ids = ["b", "c", "d", "e"].map((n) => `asset-a-${n}`);
    await handle.db
      .insert(deliverables)
      .values(ids.map((id) => ({ id, workspaceId: "a", projectId: "project-a", name: id })));
    await handle.db.insert(versions).values(
      ids.map((id) => ({
        id: `version-${id}`,
        workspaceId: "a",
        deliverableId: id,
        versionNumber: 1,
        originalKey: KEYS.originalKey,
        uploadedBy: ownerId,
        isClientVisible: true,
        processingStatus: "ready" as const,
      })),
    );
    const five = await count();
    expect([one.shown, five.shown]).toEqual([1, 5]);
    expect(five.calls).toBe(one.calls);
    expect(one.calls).toBeGreaterThan(0);
  });

  it("project videos", async () => {
    const response = await asClient("GET", "/projects/project-a/videos");
    expectClean(response);
    expect(response.json()).toMatchObject({
      assets: expect.arrayContaining([
        expect.objectContaining({ id: "asset-a", versions: [expect.objectContaining({ id: "version-a" })] }),
      ]),
    });
  });

  it.each(["", "?archived=true", "?archived=false"])("folder counts of project videos%s", async (query) => {
    const response = await asClient("GET", `/projects/project-a/videos${query}`);
    expectClean(response);
    expect(response.body).not.toContain(HIDDEN_FOLDER);
    // The five videos the client sees are all unfiled; the internal one counts nowhere.
    expect(response.json().folderCounts).toEqual({ all: 5, unfiled: 5, archived: 0, folders: [] });
  });

  it("version page", async () => {
    const response = await asClient("GET", "/videos/versions/version-a");
    expectClean(response);
    expect(response.json()).not.toHaveProperty("asset");
    const notes = await asClient("GET", "/videos/versions/version-a/comments");
    expectClean(notes);
    expect(notes.body).toContain("Aurora note");
  });

  it("carries its seeded decision for staff, so the checks above have something to leak", async () => {
    const response = await asOwnerA("GET", "/videos/versions/version-a");
    expect(response.json()).toMatchObject({ decisions: [{ reason: "studio-only-reason", by: { name: "Dana Decider" } }] });
  });

  it("the paged comments route", async () => {
    const response = await asClient("GET", "/videos/versions/version-a/comments");
    expectClean(response);
    expect((response.json() as { comments: unknown[] }).comments.length).toBeGreaterThan(0);
  });

  it("counts client replies only", async () => {
    const response = await asClient("GET", "/videos/versions/version-a/comments");
    expectClean(response);
    const seen = (response.json() as { comments: { id: string; replyCount: number }[] }).comments;
    expect(seen.find((c) => c.id === "comment-a-client")!.replyCount).toBe(1);
  });

  it("cannot resolve or answer an internal comment", async () => {
    for (const verb of ["resolve", "reopen"]) {
      expectClean(await asClient("POST", `/comments/comment-a-internal/${verb}`, {}), 404);
    }
    expectClean(
      await asClient("POST", "/videos/versions/version-a/comments", {
        body: "Reply",
        frame: null,
        parentId: "comment-a-internal",
      }),
      404,
    );
  });

  it("comment", async () => {
    const response = await asClient("POST", "/videos/versions/version-a/comments", {
      body: "Love the opening",
      frame: 0,
      visibility: "internal",
    });
    expectClean(response, 201);
    expect(response.body).toContain("Love the opening");
    expect(response.json()).toMatchObject({ comment: { replyCount: 0 } });
  });

  it("resolves and reopens their own thread, counting only its live client replies", async () => {
    const created = await asClient("POST", "/videos/versions/version-a/comments", { body: "Mine", frame: 1 });
    expectClean(created, 201);
    expect(created.json()).toMatchObject({ comment: { replyCount: 0 } });
    const { id } = (created.json() as { comment: { id: string } }).comment;

    const reply = (suffix: string, audience: "client" | "internal", deletedAt: Date | null = null) => ({
      id: `${suffix}-${id}`,
      workspaceId: "a",
      versionId: "version-a",
      authorUserId: ownerId,
      parentId: id,
      body: { type: "doc" },
      plainText: audience === "client" ? "Shown answer" : "studio-only-answer",
      audience,
      deletedAt,
    });
    await handle.db
      .insert(comments)
      .values([reply("kept", "client"), reply("hidden", "internal"), reply("removed", "client", new Date())]);

    for (const verb of ["resolve", "reopen"]) {
      const response = await asClient("POST", `/comments/${id}/${verb}`, {});
      expectClean(response);
      expect(response.json(), verb).toMatchObject({ comment: { id, replyCount: 1 } });
    }
    const page = await asClient("GET", "/videos/versions/version-a/comments");
    expectClean(page);
    const shown = (page.json() as { comments: { id: string; replyCount: number }[] }).comments;
    expect(shown.find((c) => c.id === id)!.replyCount).toBe(1);
  });
});

describe("guest responses", () => {
  const share = "/api/v1/share/token-a";

  it("an unnamed guest may look, and may not comment", async () => {
    const page = await app.inject({ method: "GET", url: share });
    expectClean(page);
    expect(page.json()).toMatchObject({ guest: null, versions: [{ id: "version-a" }] });
    const [version] = (page.json() as { versions: { _perm: { actions: string[] } }[] }).versions;
    expect(version!._perm.actions).toContain("view");
    expect(version!._perm.actions).not.toContain("comment");

    const posted = await app.inject({
      method: "POST",
      url: `${share}/versions/version-a/comments`,
      payload: { body: "anonymous", frame: 0 },
    });
    expect(posted.statusCode).toBe(401);
  });

  it("a named guest", async () => {
    const entry = await app.inject({
      method: "POST",
      url: `${share}/guest`,
      payload: { name: "Gale Guest", email: "gale@client.test" },
    });
    expectClean(entry);
    const headers = { cookie: cookieOf(entry) };

    const posted = await app.inject({
      method: "POST",
      url: `${share}/versions/version-a/comments`,
      headers,
      payload: { body: "Trim the end", frame: 0 },
    });
    expectClean(posted, 201);
    const page = await app.inject({ method: "GET", url: share, headers });
    expectClean(page);
    expect(page.body).toContain("Trim the end");
    const shown = (page.json() as { comments: { id: string; replyCount: number }[] }).comments;
    expect(shown.find((c) => c.id === "comment-a-client")!.replyCount).toBe(1);

    const reply = await app.inject({
      method: "POST",
      url: `${share}/versions/version-a/comments`,
      headers,
      payload: { body: "Reply", frame: null, parentId: "comment-a-internal" },
    });
    expectClean(reply, 404);
  });
});
