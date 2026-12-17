/**
 * No N+1 in the review reads and writes (ARCHITECTURE §5.4): the same requests
 * cost the same number of queries with 1 seat or deliverable and with 50.
 * Counted at the connection pool, so nothing slips past the repository.
 */
import { randomUUID } from "node:crypto";
import {
  deliverables,
  eq,
  generateId,
  reviewRequestReviewers,
  reviewRequests,
  tasks,
  users,
  versions,
  workflowStatuses,
  workspaceMembers,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { analyzeTestDatabase, app, handle, PASSWORD, startHarness, stopHarness } from "../test/fixtures.js";

const HEADERS = { origin: "http://localhost:3000", "x-workspace-slug": "studio-a" };
let pmCookie = "";
let pmId = "";
let editorId = "";

async function signIn(email: string) {
  const response = await app.inject({ method: "POST", url: "/api/auth/sign-in/email", headers: HEADERS, payload: { email, password: PASSWORD } });
  return [response.headers["set-cookie"] ?? []].flat().map((entry) => entry.split(";")[0]).join("; ");
}

beforeAll(async () => {
  await startHarness();
  const { db } = handle;
  for (const [who, role] of [["pm", "project_manager"], ["editor", "editor"]] as const) {
    const email = `${who}@starship.test`;
    await app.inject({ method: "POST", url: "/api/auth/sign-up/email", headers: HEADERS, payload: { name: who, email, password: PASSWORD } });
    const [user] = await db.update(users).set({ emailVerified: true }).where(eq(users.email, email)).returning();
    await db.insert(workspaceMembers).values({ id: `m-${who}`, workspaceId: "a", userId: user!.id, role });
    if (who === "pm") pmId = user!.id;
    else editorId = user!.id;
  }
  pmCookie = await signIn("pm@starship.test");
  await db.insert(workflowStatuses).values(
    (["in_progress", "in_review"] as const).map((systemCategory, position) => ({
      id: `status-a-${systemCategory}`, workspaceId: "a", label: systemCategory, systemCategory, position: position + 1,
    })),
  );
  await analyzeTestDatabase();
}, 60_000);
afterAll(stopHarness);

/** A deliverable whose version is in review with an open request seating the PM and `guests` guests. */
async function reviewed(options: { guests: number; rule?: "any" | "all" }) {
  const taskId = generateId();
  const deliverableId = generateId();
  const versionId = generateId();
  const requestId = generateId();
  await handle.db.insert(tasks).values({ id: taskId, workspaceId: "a", projectId: "project-a", statusId: "status-a-in_review", title: "Cut" });
  await handle.db.insert(deliverables).values({ id: deliverableId, workspaceId: "a", projectId: "project-a", taskId, name: "Cut", createdById: editorId });
  await handle.db.insert(versions).values({
    id: versionId, workspaceId: "a", deliverableId, versionNumber: 1, originalKey: "a/cut.mp4",
    uploadedBy: editorId, processingStatus: "ready", reviewStatus: "in_review",
  });
  await handle.db.update(deliverables).set({ currentVersionId: versionId, status: "in_review" }).where(eq(deliverables.id, deliverableId));
  await handle.db.insert(reviewRequests).values({
    id: requestId, workspaceId: "a", projectId: "project-a", deliverableId, versionId,
    stage: "internal", rule: options.rule ?? "any", statusBefore: "draft", requestedBy: editorId,
  });
  const seats = [
    { id: generateId(), workspaceId: "a", requestId, userId: pmId, guestEmail: null },
    ...Array.from({ length: options.guests }, (_, n) => ({
      id: generateId(), workspaceId: "a", requestId, userId: null, guestEmail: `g${n}-${requestId.slice(0, 8)}@example.com`,
    })),
  ];
  await handle.db.insert(reviewRequestReviewers).values(seats);
  return { versionId, requestId, deliverableId };
}

/** Queries one request costs at the pool. */
async function cost(run: () => Promise<{ statusCode: number; body: string }>, status: number) {
  const spy = vi.spyOn(handle.pool, "query");
  const response = await run();
  const count = spy.mock.calls.length;
  spy.mockRestore();
  expect(response.statusCode, response.body).toBe(status);
  return count;
}

const get = (url: string) => app.inject({ method: "GET", url: `/api/v1/workspace${url}`, headers: { ...HEADERS, cookie: pmCookie } });

describe("review query counts", () => {
  it("version GET with 1 and with 50 seats on the open request", async () => {
    const small = await reviewed({ guests: 0 });
    const large = await reviewed({ guests: 49 });
    await analyzeTestDatabase();
    await get(`/videos/versions/${small.versionId}`); // warm
    const one = await cost(() => get(`/videos/versions/${small.versionId}`), 200);
    const fifty = await cost(() => get(`/videos/versions/${large.versionId}`), 200);
    expect(one).toBeGreaterThan(0);
    expect(fifty).toBe(one);
  });

  it("project videos list with 1 and with 50 deliverables, each with an open request", async () => {
    await reviewed({ guests: 1 });
    await analyzeTestDatabase();
    await get("/projects/project-a/videos");
    const before = await cost(() => get("/projects/project-a/videos"), 200);
    for (let n = 0; n < 49; n++) await reviewed({ guests: 1 });
    await analyzeTestDatabase();
    const after = await cost(() => get("/projects/project-a/videos"), 200);
    expect(before).toBeGreaterThan(0);
    expect(after).toBe(before);
  });

  it("deciding an ALL request with 1 and with 50 seats", async () => {
    const small = await reviewed({ guests: 1, rule: "all" });
    const large = await reviewed({ guests: 49, rule: "all" });
    await analyzeTestDatabase();
    const decide = (requestId: string) =>
      app.inject({
        method: "POST",
        url: `/api/v1/workspace/review-requests/${requestId}/decisions`,
        headers: { ...HEADERS, cookie: pmCookie, "idempotency-key": randomUUID() },
        payload: { decision: "approve" },
      });
    const one = await cost(() => decide(small.requestId), 201);
    const fifty = await cost(() => decide(large.requestId), 201);
    expect(one).toBeGreaterThan(0);
    expect(fifty).toBe(one);
  });
});
