/**
 * The request-scoped authorize helper (A5.3a), through throwaway routes on a
 * real server: denial mapping, one actor load per request and query count.
 */
import {
  deliverables,
  eq,
  projectMemberAssignments,
  versions,
  workspaceMembers,
  type DbClientHandle,
  guestIdentities,
  guestSessions,
} from "@repo/db/testing";
import { randomUUID } from "node:crypto";
import { createAuth } from "@repo/auth";
import { createRepository } from "@repo/db";
import type { FastifyRequest } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { asOwnerA, handle, startHarnessWith, stopHarness } from "../test/fixtures.js";
import { requireGuestAuthz, requireRequestAuthz } from "./middleware/authz.js";
import type { DomainConfig } from "./lib/domain.js";

const domainConfig: DomainConfig = {
  nodeEnv: "test",
  rootDomain: "localhost",
  appDomain: "localhost",
  apiDomain: "localhost",
  realtimeDomain: "localhost",
  appUrl: "http://localhost:3000",
  apiUrl: "http://localhost:4000",
};

/** Reads sessions the harness signed in: same database and secret. */
const authFor = (database: DbClientHandle) =>
  createAuth({
    db: database.db,
    secret: "tenant-isolation-test-secret-0123456789",
    baseURL: "http://localhost:4000",
    appURL: "http://localhost:3000",
    rootDomain: "localhost",
    nodeEnv: "test",
    sendEmail: async () => undefined,
  });

beforeAll(async () => {
  await startHarnessWith((app) => {
      const deps = () => ({ db: handle.db, auth: authFor(handle), domainConfig });
      app.get<{ Params: { action: "view" | "upload"; id: string } }>(
        "/api/v1/workspace/probe/:action/:id",
        async (request) => {
          const authz = await requireRequestAuthz(deps(), request);
          expect(await requireRequestAuthz(deps(), request)).toBe(authz);
          const resource = { kind: "deliverable", id: request.params.id } as const;
          const policy = await authz.authorize(resource, request.params.action);
          return { actor: authz.actor.kind, actions: authz.allowedActions(policy, resource).actions };
        },
      );
      app.get<{ Querystring: { ids: string } }>("/api/v1/workspace/probe-page", async (request) => {
        const authz = await requireRequestAuthz(deps(), request);
        const policy = await authz.load({ deliverableIds: request.query.ids.split(",") });
        return { loaded: policy.deliverables.size };
      });
  });
}, 60_000);
afterAll(stopHarness);

const probe = (action: "view" | "upload", id: string) => asOwnerA("GET", `/probe/${action}/${id}`);

describe("request authz", () => {
  it("allows what authorize allows", async () => {
    const response = await probe("view", "asset-a");
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ actor: "member" });
  });

  it("answers 404 for another workspace's resource", async () => {
    const response = await probe("view", "asset-b");
    expect(response.statusCode, response.body).toBe(404);
    expect(response.json()).toEqual({ code: "NOT_FOUND", message: "Not found.", reason: "not_found" });
  });

  it("answers 409 with the domain code for a state denial that has one", async () => {
    await handle.db.update(deliverables).set({ deliveredAt: new Date() }).where(eq(deliverables.id, "asset-a"));
    try {
      const response = await probe("upload", "asset-a");
      expect(response.statusCode, response.body).toBe(409);
      expect(response.json()).toMatchObject({ code: "DELIVERABLE_DELIVERED", reason: "state" });
    } finally {
      await handle.db.update(deliverables).set({ deliveredAt: null }).where(eq(deliverables.id, "asset-a"));
    }
  });

  it("reads the role and grants on each request: a demoted member loses sight", async () => {
    await handle.db.update(workspaceMembers).set({ role: "editor" }).where(eq(workspaceMembers.id, "member-a"));
    await handle.db.delete(projectMemberAssignments).where(eq(projectMemberAssignments.memberId, "member-a"));
    try {
      // The deliverable has no task, so an unassigned editor cannot see it.
      const hidden = await probe("view", "asset-a");
      expect(hidden.statusCode, hidden.body).toBe(404);
      expect(hidden.json()).toMatchObject({ reason: "not_member" });
    } finally {
      await handle.db
        .update(workspaceMembers)
        .set({ role: "agency_owner" })
        .where(eq(workspaceMembers.id, "member-a"));
    }
  });

  it("answers 403 to someone with no membership in the workspace", async () => {
    await handle.db.update(workspaceMembers).set({ workspaceId: "b", id: "moved" }).where(eq(workspaceMembers.id, "member-a"));
    try {
      const response = await probe("view", "asset-a");
      expect(response.statusCode, response.body).toBe(403);
    } finally {
      await handle.db.update(workspaceMembers).set({ workspaceId: "a", id: "member-a" }).where(eq(workspaceMembers.id, "moved"));
    }
  });

  it("costs the same queries for 1 and 20 deliverables", async () => {
    const [version] = await handle.db.select().from(versions).where(eq(versions.id, "version-a"));
    const ids = Array.from({ length: 20 }, (_, n) => `page-${n}`);
    for (const id of ids) {
      await handle.db.insert(deliverables).values({ id, workspaceId: "a", projectId: "project-a", name: `Cut ${id}` });
      await handle.db
        .insert(versions)
        .values({ ...version!, id: `v-${id}`, deliverableId: id });
    }
    const queries = async (wanted: string[]) => {
      const spy = vi.spyOn(handle.pool, "query");
      const response = await asOwnerA("GET", `/probe-page?ids=${wanted.join(",")}`);
      expect(response.json()).toEqual({ loaded: wanted.length });
      const count = spy.mock.calls.length;
      spy.mockRestore();
      return count;
    };
    const one = await queries(ids.slice(0, 1));
    expect(one).toBeGreaterThan(0);
    expect(await queries(ids)).toBe(one);
  });

  it("takes a guest's verification from the session, never from the identity", async () => {
    const repo = createRepository(handle.db).systemScope("a", "test fixtures");
    await repo.insert(guestIdentities).values({
      id: "3f0c1d52-8c1e-4b7a-9d2a-6f1e2b9c4a10",
      shareLinkId: "link-a",
      email: "dana@nimbus.example",
      displayName: "Dana Ruiz",
      verifiedAt: new Date(),
    });
    const enter = async (verifiedAt: Date | null) => {
      const [row] = await repo
        .insert(guestSessions)
        .values({
          id: randomUUID(),
          shareLinkId: "link-a",
          guestIdentityId: "3f0c1d52-8c1e-4b7a-9d2a-6f1e2b9c4a10",
          displayName: "Dana",
          tokenHash: randomUUID(),
          verifiedAt,
          lastSeenAt: new Date(),
          expiresAt: new Date(Date.now() + 60_000),
        })
        .returning({ id: guestSessions.id });
      const session = { workspaceId: "a", shareLinkId: "link-a", sessionId: row!.id };
      return (await requireGuestAuthz(handle.db, {} as FastifyRequest, session)).actor;
    };
    expect(await enter(null)).toMatchObject({ kind: "guest", emailVerified: false });
    expect(await enter(new Date())).toMatchObject({ kind: "guest", emailVerified: true });
  });
});
