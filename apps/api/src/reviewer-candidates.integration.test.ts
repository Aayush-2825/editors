/**
 * B3a: `GET /videos/versions/:versionId/reviewer-candidates?stage=`. The list is
 * exactly who a review request would accept, names and roles only, staff only.
 */
import {
  clientProjectAccess,
  clients,
  deliverables,
  eq,
  generateId,
  projects,
  tasks,
  users,
  versions,
  workspaceMembers,
  workspaces,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, handle, inviteUser } from "../test/fixtures.js";
import {
  as,
  cookies,
  HEADERS,
  ids,
  json,
  open,
  startReviewsHarness,
  stopHarness,
  versionRow,
  world,
  type Who,
} from "../test/reviews-harness.js";

/** Extra client contacts: a second eligible one, a deleted one, and one of another client. */
const extra = { client3: "", clientDeleted: "", clientOther: "" };
let outsider = "";

beforeAll(async () => {
  await startReviewsHarness();
  const { db } = handle;
  await db.insert(clients).values({ id: "client-other", workspaceId: "a", name: "Other Co" });
  for (const [who, clientId] of [["client3", "client-a"], ["clientDeleted", "client-a"], ["clientOther", "client-other"]] as const) {
    const { userId } = await inviteUser({ email: `${who.toLowerCase()}@starship.test`, name: who, headers: HEADERS });
    extra[who] = userId;
    await db.insert(workspaceMembers).values({ id: `m-${who}`, workspaceId: "a", userId, role: "client_reviewer", clientId });
    // A grant on project-a whatever the client: only the member's own client makes it count.
    await db.insert(clientProjectAccess).values({ id: generateId(), workspaceId: "a", clientId, memberId: `m-${who}`, projectId: "project-a" });
  }
  // Accounts deleted while their membership and grant rows are still there.
  await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, ids.gone));
  await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, extra.clientDeleted));
  const [other] = await db.select({ id: users.id }).from(users).where(eq(users.email, "owner@borealis.test"));
  outsider = other!.id;
}, 60_000);
afterAll(stopHarness);

type Stage = "internal" | "client";
const candidates = (who: Who, versionId: string, stage: Stage) =>
  as(who, "GET", `/videos/versions/${versionId}/reviewer-candidates?stage=${stage}`);

/** A version a request of `stage` can open on: the client stage needs an internal approval first. */
async function ready(stage: Stage, uploader: Who = "editor") {
  const w = await world({ uploader });
  if (stage === "client") {
    await handle.db.update(versions).set({ reviewStatus: "internal_approved" }).where(eq(versions.id, w.versionId));
  }
  return w;
}

async function listed(who: Who, versionId: string, stage: Stage): Promise<string[]> {
  const response = await candidates(who, versionId, stage);
  expect(response.statusCode, response.body).toBe(200);
  return (json(response).candidates as { userId: string }[]).map((row) => row.userId);
}

const nameOf = (id: string) =>
  Object.entries({ ...ids, ...extra, outsider }).find(([, value]) => value === id)?.[0] ?? id;

describe("who is listed", () => {
  const EXPECTED = {
    // The uploader is pm; `gone` is a deleted PM.
    internal: ["owner", "owner2", "pm2", "gone2", "leaver"],
    client: ["client", "client3"],
  } as const;

  it.each(["internal", "client"] as const)("%s stage: exactly the eligible people", async (stage) => {
    const w = await ready(stage, "pm");
    const found = (await listed("owner", w.versionId, stage)).map(nameOf).sort();
    expect(found).toEqual([...EXPECTED[stage]].sort());
  });

  it.each(["internal", "client"] as const)("%s stage: being listed equals a request with that seat succeeding", async (stage) => {
    let w = await ready(stage, "pm");
    const offered = new Set(await listed("owner", w.versionId, stage));
    const members = await handle.db.select({ userId: workspaceMembers.userId }).from(workspaceMembers).where(eq(workspaceMembers.workspaceId, "a"));
    const everyone = [...members.map((member) => member.userId), outsider];
    expect(everyone.length).toBeGreaterThan(14);
    expect(offered.size).toBeGreaterThan(0);
    const disagreements: string[] = [];
    for (const userId of everyone) {
      const response = await as("owner", "POST", `/videos/versions/${w.versionId}/review-requests`, {
        stage,
        reviewers: [{ userId }],
        expectedRowVersion: (await versionRow(w.versionId)).rowVersion,
      });
      const expected = offered.has(userId) ? [201, undefined] : [422, "REVIEWER_NOT_ELIGIBLE"];
      if (response.statusCode !== expected[0] || json(response).code !== expected[1]) {
        disagreements.push(`${nameOf(userId)}: listed ${offered.has(userId)}, request ${response.statusCode} ${response.body}`);
      }
      if (response.statusCode === 201) w = await ready(stage, "pm");
    }
    expect(disagreements).toEqual([]);
  });

  it("gives name, role and kind, ordered by name, and no email", async () => {
    const internal = await candidates("owner", (await ready("internal")).versionId, "internal");
    const rows = json(internal).candidates as { name: string }[];
    expect(rows.map((row) => row.name)).toEqual([...rows.map((row) => row.name)].sort((a, b) => a.localeCompare(b)));
    expect(rows.find((row) => row.name === "pm2")).toEqual({ userId: ids.pm2, name: "pm2", role: "project_manager", kind: "team" });
    const client = await candidates("owner", (await ready("client")).versionId, "client");
    expect(json(client).candidates).toContainEqual({ userId: ids.client, name: "client", role: "client_reviewer", kind: "client" });
    expect(internal.body + client.body).not.toContain("@");
  });

  it("lists no client for a project without one", async () => {
    const w = await ready("client");
    await handle.db.update(projects).set({ clientId: null }).where(eq(projects.id, "project-a"));
    try {
      expect(await listed("owner", w.versionId, "client")).toEqual([]);
    } finally {
      await handle.db.update(projects).set({ clientId: "client-a" }).where(eq(projects.id, "project-a"));
    }
  });
});

describe("who may ask", () => {
  const code = async (who: Who, versionId: string, stage: Stage) => {
    const response = await candidates(who, versionId, stage);
    return [response.statusCode, json(response).code];
  };

  it("follows the request actions: managers both stages, editors their own internal ones", async () => {
    const internal = await ready("internal");
    const client = await ready("client");
    expect((await candidates("pm", internal.versionId, "internal")).statusCode).toBe(200);
    expect((await candidates("pm", client.versionId, "client")).statusCode).toBe(200);
    expect((await candidates("editor", internal.versionId, "internal")).statusCode).toBe(200);
    expect(await code("editor", client.versionId, "client")).toEqual([403, "FORBIDDEN"]);
    expect(await code("client", internal.versionId, "internal")).toEqual([403, "FORBIDDEN"]);
    expect(await code("client", client.versionId, "client")).toEqual([403, "FORBIDDEN"]);
    // No grant on the project: the version does not exist for this client.
    expect(await code("client2", internal.versionId, "internal")).toEqual([404, "NOT_FOUND"]);
    expect(await code("writer", internal.versionId, "internal")).toEqual([404, "NOT_FOUND"]);
    expect(await code("editor2", internal.versionId, "internal")).toEqual([404, "NOT_FOUND"]);
  });

  it("lets a task-scoped editor ask for their task's deliverable only", async () => {
    const mine = await ready("internal");
    await handle.db.update(tasks).set({ assigneeId: ids.editor2 }).where(eq(tasks.id, mine.taskId));
    expect((await candidates("editor2", mine.versionId, "internal")).statusCode).toBe(200);
    expect(await code("editor2", mine.versionId, "client")).toEqual([403, "FORBIDDEN"]);
    expect(await code("editor2", (await ready("internal")).versionId, "internal")).toEqual([404, "NOT_FOUND"]);
  });

  it("refuses the signed-out, unknown and foreign versions, and a bad stage", async () => {
    const w = await ready("internal");
    const anonymous = await app.inject({
      method: "GET",
      url: `/api/v1/workspace/videos/versions/${w.versionId}/reviewer-candidates?stage=internal`,
      headers: HEADERS,
    });
    expect(anonymous.statusCode).toBe(401);
    expect(await code("owner", "version-b", "internal")).toEqual([404, "NOT_FOUND"]);
    expect(await code("owner", generateId(), "internal")).toEqual([404, "NOT_FOUND"]);
    for (const query of ["", "?stage=guest"]) {
      const response = await app.inject({
        method: "GET",
        url: `/api/v1/workspace/videos/versions/${w.versionId}/reviewer-candidates${query}`,
        headers: { ...HEADERS, cookie: cookies.owner },
      });
      expect(response.statusCode, response.body).toBe(400);
    }
  });

  it.each(["internal", "client"] as const)("%s stage: an archived deliverable or project has no candidates", async (stage) => {
    const w = await ready(stage);
    expect((await candidates("owner", w.versionId, stage)).statusCode).toBe(200);
    await handle.db.update(deliverables).set({ isArchived: true }).where(eq(deliverables.id, w.deliverableId));
    try {
      expect(await code("owner", w.versionId, stage)).toEqual([404, "NOT_FOUND"]);
    } finally {
      await handle.db.update(deliverables).set({ isArchived: false }).where(eq(deliverables.id, w.deliverableId));
    }
    expect((await candidates("owner", w.versionId, stage)).statusCode).toBe(200);
    await handle.db.update(projects).set({ status: "archived" }).where(eq(projects.id, "project-a"));
    try {
      expect(await code("owner", w.versionId, stage)).toEqual([404, "NOT_FOUND"]);
    } finally {
      await handle.db.update(projects).set({ status: "active" }).where(eq(projects.id, "project-a"));
    }
  });

  it("answers 409 where a request of that stage cannot open", async () => {
    const draft = await ready("internal");
    expect(await code("pm", draft.versionId, "client")).toEqual([409, "INVALID_TRANSITION"]);
    await handle.db.update(versions).set({ processingStatus: "processing" }).where(eq(versions.id, draft.versionId));
    expect(await code("pm", draft.versionId, "internal")).toEqual([409, "INVALID_TRANSITION"]);
  });

  it("with a request open, serves whoever may amend it, for its own stage only", async () => {
    const w = await ready("internal");
    await open(w, "editor", { reviewers: [{ userId: ids.pm }] });
    expect((await candidates("editor", w.versionId, "internal")).statusCode).toBe(200);
    expect((await candidates("pm", w.versionId, "internal")).statusCode).toBe(200);
    // An editor who asked for an internal review never reads the client list.
    expect(await code("editor", w.versionId, "client")).toEqual([403, "FORBIDDEN"]);
    expect(await code("pm", w.versionId, "client")).toEqual([409, "INVALID_TRANSITION"]);

    const theirs = await ready("internal");
    await open(theirs, "pm", { reviewers: [{ userId: ids.pm2 }] });
    // The editor's own upload and task, but someone else's request.
    expect(await code("editor", theirs.versionId, "internal")).toEqual([403, "FORBIDDEN"]);
  });

  it("is refused in a read-only workspace", async () => {
    const w = await ready("internal");
    await handle.db.update(workspaces).set({ status: "read_only" }).where(eq(workspaces.id, "a"));
    try {
      expect(await code("owner", w.versionId, "internal")).toEqual([403, "FORBIDDEN"]);
    } finally {
      await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
    }
  });
});
