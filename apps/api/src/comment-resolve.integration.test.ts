/**
 * B2a: resolve and reopen. Comments have no row version, so each command is one
 * conditional update: repeating it changes nothing and writes no audit row.
 */
import {
  auditLogs,
  clientProjectAccess,
  comments,
  eq,
  generateId,
  guestIdentities,
  versions,
  workspaces,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, handle } from "../test/fixtures.js";
import { as, ids, json, startReviewsHarness, stopHarness, world, type Who } from "../test/reviews-harness.js";

/** Queries sent by any client of the test pool, inside transactions too. */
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
  // A second contact of the same client, and the scriptwriter on the project.
  await handle.db.insert(clientProjectAccess).values({
    id: generateId(),
    workspaceId: "a",
    clientId: "client-a",
    memberId: "m-client2",
    projectId: "project-a",
  });
  const assigned = await as("pm", "PUT", "/projects/project-a/member-assignments", { memberId: "m-writer", assigned: true });
  expect(assigned.statusCode, assigned.body).toBe(200);
}, 90_000);
afterAll(async () => {
  restoreCounter();
  await stopHarness();
});

async function note(
  versionId: string,
  author: Who,
  audience: "client" | "internal",
  extra: Partial<typeof comments.$inferInsert> = {},
) {
  const id = generateId();
  await handle.db.insert(comments).values({
    id,
    workspaceId: "a",
    versionId,
    authorUserId: ids[author],
    body: { type: "doc" },
    plainText: `${audience} note by ${author}`,
    audience,
    ...extra,
  });
  return id;
}

const act = (who: Who, commentId: string, verb: "resolve" | "reopen" = "resolve") =>
  as(who, "POST", `/comments/${commentId}/${verb}`, {}, null);
const resolvedAt = async (id: string) =>
  (await handle.db.select({ at: comments.resolvedAt }).from(comments).where(eq(comments.id, id)))[0]!.at;
const audited = async (id: string) =>
  (await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, id))).map((row) => row.action).sort();

describe("resolve and reopen", () => {
  it.each(["owner", "pm", "editor"] as const)("lets %s resolve and reopen any comment", async (who) => {
    const w = await world();
    for (const audience of ["client", "internal"] as const) {
      const id = await note(w.versionId, "pm", audience);
      const resolved = await act(who, id);
      expect(resolved.statusCode, resolved.body).toBe(200);
      expect(json(resolved).comment).toMatchObject({ id, audience });
      expect(json(resolved).comment.resolvedAt).not.toBeNull();
      const reopened = await act(who, id, "reopen");
      expect(reopened.statusCode, reopened.body).toBe(200);
      expect(json(reopened).comment.resolvedAt).toBeNull();
      expect(await audited(id)).toEqual(["comment.reopened", "comment.resolved"]);
    }
  });

  it("refuses a scriptwriter, and hides the comment from an unassigned editor", async () => {
    const w = await world();
    const id = await note(w.versionId, "pm", "internal");
    for (const verb of ["resolve", "reopen"] as const) {
      expect((await act("writer", id, verb)).statusCode).toBe(403);
      expect((await act("editor2", id, verb)).statusCode).toBe(404);
    }
    expect(await resolvedAt(id)).toBeNull();
    expect(await audited(id)).toEqual([]);
  });

  it("lets a client resolve only their own comment, and answers without staff fields", async () => {
    const w = await world();
    const own = await note(w.versionId, "client", "client");
    const staff = await note(w.versionId, "pm", "client");
    const internal = await note(w.versionId, "pm", "internal");

    const resolved = await act("client", own);
    expect(resolved.statusCode, resolved.body).toBe(200);
    expect(json(resolved).comment).toMatchObject({ id: own });
    expect(json(resolved).comment).not.toHaveProperty("audience");

    expect((await act("client2", own)).statusCode).toBe(403);
    expect((await act("client", staff)).statusCode).toBe(403);
    expect((await act("client", internal)).statusCode).toBe(404);
    expect((await act("client", internal, "reopen")).statusCode).toBe(404);
    expect(await audited(staff)).toEqual([]);
    expect(await audited(internal)).toEqual([]);
  });

  it("refuses a guest session, which has no route to resolve with", async () => {
    const w = await world();
    const id = await note(w.versionId, "pm", "client");
    const link = await as("pm", "POST", "/share-links", {
      scope: "video",
      assetId: w.deliverableId,
      projectId: "project-a",
      canComment: true,
    });
    expect(link.statusCode, link.body).toBe(201);
    const { token } = json(link);
    const entry = await app.inject({
      method: "POST",
      url: `/api/v1/share/${token}/guest`,
      payload: { name: "Gale Guest", email: "gale@client.test" },
    });
    const cookie = [entry.headers["set-cookie"] ?? []]
      .flat()
      .map((value) => value.split(";")[0])
      .join("; ");
    expect(cookie, entry.body).toContain("=");

    for (const verb of ["resolve", "reopen"]) {
      const workspace = await app.inject({
        method: "POST",
        url: `/api/v1/workspace/comments/${id}/${verb}`,
        headers: { cookie, "x-workspace-slug": "studio-a", origin: "http://localhost:3000" },
        payload: {},
      });
      expect(workspace.statusCode, workspace.body).toBe(401);
      const share = await app.inject({
        method: "POST",
        url: `/api/v1/share/${token}/comments/${id}/${verb}`,
        headers: { cookie },
        payload: {},
      });
      expect(share.statusCode, share.body).toBe(404);
    }
    expect(await resolvedAt(id)).toBeNull();
    expect(await audited(id)).toEqual([]);
  });

  it("refuses a deleted comment, another workspace and a read-only workspace", async () => {
    const w = await world();
    const gone = await note(w.versionId, "pm", "internal", { deletedAt: new Date() });
    expect((await act("pm", gone)).statusCode).toBe(403);
    expect((await act("pm", "comment-b-client")).statusCode).toBe(404);

    const id = await note(w.versionId, "pm", "client");
    await handle.db.update(workspaces).set({ status: "read_only" }).where(eq(workspaces.id, "a"));
    try {
      expect((await act("pm", id)).statusCode).toBe(403);
    } finally {
      await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
    }
    expect(await resolvedAt(id)).toBeNull();
    expect(await audited(id)).toEqual([]);
  });

  it("answers a repeat with the current comment and writes nothing", async () => {
    const w = await world();
    const id = await note(w.versionId, "pm", "internal");
    expect((await act("pm", id, "reopen")).statusCode).toBe(200);
    expect(await audited(id)).toEqual([]);

    const first = await act("pm", id);
    const again = await act("owner", id);
    expect([first.statusCode, again.statusCode]).toEqual([200, 200]);
    expect(json(again).comment.resolvedAt).toBe(json(first).comment.resolvedAt);
    expect(await audited(id)).toEqual(["comment.resolved"]);
  });
});

describe("resolve and reopen under concurrency", () => {
  const ROUNDS = 50;

  it(`writes one audit row for two resolves (${ROUNDS} rounds)`, async () => {
    const w = await world();
    for (let round = 0; round < ROUNDS; round += 1) {
      const id = await note(w.versionId, "pm", "internal");
      const both = await Promise.all([act("pm", id), act("owner", id)]);
      expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
      expect(await audited(id), `round ${round}`).toEqual(["comment.resolved"]);
    }
  }, 120_000);

  it(`keeps the audit rows in step with the final state for resolve against reopen (${ROUNDS} rounds)`, async () => {
    const w = await world();
    for (let round = 0; round < ROUNDS; round += 1) {
      const startsResolved = round % 2 === 1;
      const id = await note(w.versionId, "pm", "internal", { resolvedAt: startsResolved ? new Date() : null });
      const both = await Promise.all([act("pm", id), act("owner", id, "reopen")]);
      expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
      const rows = await audited(id);
      const net = rows.filter((a) => a === "comment.resolved").length - rows.filter((a) => a === "comment.reopened").length;
      const final = (await resolvedAt(id)) !== null;
      expect(net, `round ${round}: ${rows.join()}`).toBe(Number(final) - Number(startsResolved));
    }
  }, 120_000);
});

describe("query counts", () => {
  const cost = async (who: Who, method: "GET" | "POST", url: string) => {
    queries = 0;
    const response = await as(who, method, url, method === "POST" ? {} : undefined, null);
    const count = queries;
    expect(response.statusCode, response.body).toBe(200);
    return { count, body: json(response) };
  };

  /** `n` comments on one version from staff, a client and guests. */
  async function crowded(n: number) {
    const w = await world();
    await handle.db.update(versions).set({ fpsNum: 25, fpsDen: 1 }).where(eq(versions.id, w.versionId));
    const authors: Who[] = ["pm", "editor", "owner", "client"];
    let first = "";
    for (let i = 0; i < n; i += 1) {
      if (i % 5 === 4) {
        const guest = generateId();
        await handle.db.insert(guestIdentities).values({
          id: guest,
          workspaceId: "a",
          shareLinkId: "link-a",
          email: `guest-${guest}@client.test`,
          displayName: `Guest ${i}`,
        });
        await note(w.versionId, "pm", "client", { authorUserId: null, guestIdentityId: guest, guestName: `Guest ${i}`, frame: i });
      } else {
        const id = await note(w.versionId, authors[i % authors.length]!, "client", {
          frame: i,
          parentId: first || null,
        });
        first ||= id;
      }
    }
    return { ...w, first };
  }

  it("reads a version with 50 comments as cheaply as with 1, for staff and clients", async () => {
    const small = await crowded(1);
    const large = await crowded(50);
    for (const who of ["pm", "client"] as const) {
      const one = await cost(who, "GET", `/videos/versions/${small.versionId}/comments`);
      const many = await cost(who, "GET", `/videos/versions/${large.versionId}/comments`);
      expect([one.body.comments.length, many.body.comments.length]).toEqual([1, 50]);
      expect(one.count).toBeGreaterThan(0);
      expect(many.count, who).toBe(one.count);
    }
  }, 60_000);

  it("resolves a thread with 49 replies as cheaply as a single comment", async () => {
    const small = await crowded(1);
    const large = await crowded(50);
    const one = await cost("pm", "POST", `/comments/${small.first}/resolve`);
    const many = await cost("pm", "POST", `/comments/${large.first}/resolve`);
    expect(many.body.comment.replyCount).toBeGreaterThan(20);
    expect(one.count).toBeGreaterThan(0);
    expect(many.count).toBe(one.count);
  }, 60_000);
});
