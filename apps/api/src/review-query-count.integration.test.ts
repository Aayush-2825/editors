/**
 * No N+1 in the review reads and writes (ARCHITECTURE §5.4): the same requests
 * cost the same number of queries with 1 seat or deliverable and with 50.
 * Counted at the database client (every query of every pooled connection,
 * inside transactions too), so nothing slips past the repository.
 *
 * Why a count once read 0 (A9 review I): `cost` spied on `pool.query`, which
 * (a) never sees queries inside a transaction (they run on a checked-out
 * client: a decide sent 34 queries, the spy saw 13), and (b) was one shared
 * spy: when the 50-deliverable test overran its 15 s budget under full-suite
 * load, vitest moved on while that test's `cost` was still running, and its
 * `mockRestore()` removed the next test's spy mid-request. Reproduced by
 * giving that test a 400 ms budget. Now one counter is installed for the
 * file, a measurement refuses to overlap another, and the fixtures are
 * inserted in bulk so the test stays well inside its budget.
 */
import { randomUUID } from "node:crypto";
import {
  clientProjectAccess,
  clients,
  deliverables,
  eq,
  generateId,
  projects,
  reviewDecisions,
  reviewRequestReviewers,
  reviewRequests,
  tasks,
  users,
  versions,
  workflowStatuses,
  workspaceMembers,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyzeTestDatabase, app, handle, inviteUser, PASSWORD, startHarness, stopHarness } from "../test/fixtures.js";

const HEADERS = { origin: "http://localhost:3000", "x-workspace-slug": "studio-a" };
let pmCookie = "";
let pmId = "";
let editorId = "";

async function signIn(email: string) {
  const response = await app.inject({ method: "POST", url: "/api/auth/sign-in/email", headers: HEADERS, payload: { email, password: PASSWORD } });
  return [response.headers["set-cookie"] ?? []].flat().map((entry) => entry.split(";")[0]).join("; ");
}

/** Queries sent by any client of the test pool; installed once for the file. */
let queries = 0;
let measuring = false;
/** Fixture builds in flight, and whether one ran during a measurement. */
let building = 0;
let interfered = false;
let restoreCounter = () => {};

function installCounter() {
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
}

beforeAll(async () => {
  await startHarness();
  installCounter();
  const { db } = handle;
  for (const [who, role] of [["pm", "project_manager"], ["editor", "editor"]] as const) {
    const email = `${who}@starship.test`;
    const user = { id: (await inviteUser({ email, name: who, headers: HEADERS })).userId };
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
afterAll(async () => {
  restoreCounter();
  await stopHarness();
});

/** A deliverable whose version is in review with an open request seating the PM and `guests` guests. */
async function reviewed(options: { guests: number; rule?: "any" | "all" }) {
  building += 1;
  if (measuring) interfered = true;
  try {
    return await buildReviewed(options);
  } finally {
    building -= 1;
  }
}

async function buildReviewed(options: { guests: number; rule?: "any" | "all" }) {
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

/** Queries one request costs, transactions included. Never overlaps another measurement. */
async function cost(run: () => Promise<{ statusCode: number; body: string }>, status: number) {
  const overlap = "measurement overlapped other work: an earlier test is still running (did it time out?)";
  if (measuring || building > 0) throw new Error(overlap);
  measuring = true;
  interfered = false;
  const before = queries;
  try {
    const response = await run();
    const count = queries - before;
    if (interfered || building > 0) throw new Error(overlap);
    expect(response.statusCode, response.body).toBe(status);
    expect(count).toBeGreaterThan(0);
    return count;
  } finally {
    measuring = false;
  }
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

  it("reviewer candidates with 1 and with 50 eligible people", async () => {
    await handle.db.insert(clients).values({ id: "client-count", workspaceId: "a", name: "Counted Co" });
    await handle.db.insert(projects).values({ id: "project-count", workspaceId: "a", name: "Counted", clientId: "client-count" });
    const deliverableId = generateId();
    const versionId = generateId();
    await handle.db.insert(deliverables).values({ id: deliverableId, workspaceId: "a", projectId: "project-count", name: "Cut", createdById: editorId });
    await handle.db.insert(versions).values({
      id: versionId, workspaceId: "a", deliverableId, versionNumber: 1, originalKey: "a/count.mp4",
      uploadedBy: editorId, processingStatus: "ready", reviewStatus: "internal_approved",
    });
    const addContacts = async (from: number, to: number) => {
      const people = Array.from({ length: to - from }, (_, n) => `contact-${from + n}`);
      await handle.db.insert(users).values(people.map((id) => ({ id, name: id, email: `${id}@starship.test` })));
      await handle.db.insert(workspaceMembers).values(
        people.map((id) => ({ id: `m-${id}`, workspaceId: "a", userId: id, role: "client_reviewer" as const, clientId: "client-count" })),
      );
      await handle.db.insert(clientProjectAccess).values(
        people.map((id) => ({ id: generateId(), workspaceId: "a", clientId: "client-count", memberId: `m-${id}`, projectId: "project-count" })),
      );
      await analyzeTestDatabase();
    };
    const url = `/videos/versions/${versionId}/reviewer-candidates?stage=client`;
    const listed = async () => ((await get(url)).json() as { candidates: unknown[] }).candidates.length;

    await addContacts(0, 1);
    expect(await listed()).toBe(1);
    const one = await cost(() => get(url), 200);
    await addContacts(1, 50);
    expect(await listed()).toBe(50);
    const fifty = await cost(() => get(url), 200);
    expect(one).toBeGreaterThan(0);
    expect(fifty).toBe(one);
  });

  it("version GET with 1 and with 50 decisions", async () => {
    const decided = async (count: number) => {
      const made = await reviewed({ guests: count - 1, rule: "all" });
      const seats = await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, made.requestId));
      await handle.db.insert(reviewDecisions).values(
        seats.map((seat) => ({
          id: generateId(), workspaceId: "a", requestId: made.requestId, reviewerId: seat.id,
          decision: "approve" as const, decidedByKind: "member" as const, decidedById: pmId,
        })),
      );
      return made;
    };
    const small = await decided(1);
    const large = await decided(50);
    await analyzeTestDatabase();
    const listed = async (versionId: string) => ((await get(`/videos/versions/${versionId}`)).json() as { decisions: unknown[] }).decisions.length;
    expect([await listed(small.versionId), await listed(large.versionId)]).toEqual([1, 50]);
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
    // In parallel batches: 49 one by one overran the test budget under load.
    for (let batch = 0; batch < 7; batch++) await Promise.all(Array.from({ length: 7 }, () => reviewed({ guests: 1 })));
    await analyzeTestDatabase();
    const after = await cost(() => get("/projects/project-a/videos"), 200);
    expect(before).toBeGreaterThan(0);
    expect(after).toBe(before);
  });

  /** An approved or sent-back deliverable, each with its own task, assignee and client. */
  async function queued(view: "approved" | "revisions") {
    const made = await reviewed({ guests: 0 });
    const status = view === "approved" ? "approved" : "changes_requested";
    await handle.db.update(versions).set({ reviewStatus: status }).where(eq(versions.id, made.versionId));
    await handle.db
      .update(reviewRequests)
      .set({ status, closedAt: new Date() })
      .where(eq(reviewRequests.id, made.requestId));
  }

  it.each(["approved", "revisions"] as const)("review queue, %s, with 1 and with 50 rows", async (view) => {
    const url = `/review-queue?view=${view}&limit=100`;
    const rows = async () => (await get(url)).json().items.length as number;
    await queued(view);
    await analyzeTestDatabase();
    expect(await rows()).toBe(1);
    const one = await cost(() => get(url), 200);
    for (let batch = 0; batch < 7; batch++) await Promise.all(Array.from({ length: 7 }, () => queued(view)));
    await analyzeTestDatabase();
    expect(await rows()).toBe(50);
    const fifty = await cost(() => get(url), 200);
    expect(one).toBeGreaterThan(0);
    expect(fifty).toBe(one);
  }, 60_000);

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
