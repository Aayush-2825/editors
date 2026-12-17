/**
 * A8b: every route that moves access writes `member.access_changed` in its
 * transaction and publishes on `realtime:access` strictly after commit (§5.8).
 */
import { randomUUID } from "node:crypto";
import {
  clientProjectAccess,
  clients,
  eq,
  outboxEvents,
  projectMemberAssignments,
  projects,
  users,
  workspaceMembers,
} from "@repo/db/testing";
import { accessChangedEventSchema, REALTIME_ACCESS_CHANNEL, type AccessChangedEvent } from "@repo/shared";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PASSWORD, app, asOwnerA, handle, startHarnessWith, stopHarness } from "../test/fixtures.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";

interface Seen {
  readonly event: AccessChangedEvent;
  /** The outbox row already existed when the message arrived: the publish followed the commit. */
  readonly committed: boolean;
}

const runTag = randomUUID().slice(0, 8);
const ownedUserIds = new Set<string>();
let redis: Redis;
let subscriber: Redis;
let seen: Seen[] = [];
let counter = 0;
let memberId = "";
let userId = "";

const accessEvents = async (member: string) =>
  (await handle.db.select().from(outboxEvents).where(eq(outboxEvents.type, "member.access_changed"))).filter(
    (row) => row.aggregateId === member,
  );
const settle = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));
const seenFor = (targetUserId: string, workspaces: readonly string[] = ["a"]) =>
  seen.filter((s) => s.event.userId === targetUserId && workspaces.includes(s.event.workspaceId));

beforeAll(async () => {
  redis = new Redis(REDIS_URL);
  subscriber = redis.duplicate();
  await startHarnessWith(undefined, undefined, redis);
  await handle.db.insert(clients).values([
    { id: "client-a2", workspaceId: "a", name: "Nimbus Foods" },
  ]);
  subscriber.on("message", (channel, raw) => {
    if (channel !== REALTIME_ACCESS_CHANNEL) return;
    const event = accessChangedEventSchema.parse(JSON.parse(raw));
    if (!ownedUserIds.has(event.userId)) return;
    void handle.db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.type, "member.access_changed"))
      .then((rows) => {
        const committed = rows.some((row) => (row.payload as { userId?: string }).userId === event.userId);
        seen.push({ event, committed });
      });
  });
  await subscriber.subscribe(REALTIME_ACCESS_CHANNEL);
}, 60_000);
afterAll(async () => {
  await subscriber.quit().catch(() => undefined);
  await stopHarness();
  await redis.quit().catch(() => undefined);
});

beforeEach(async () => {
  seen = [];
  counter += 1;
  memberId = `member-access-${runTag}-${counter}`;
  userId = `user-access-${runTag}-${counter}`;
  ownedUserIds.add(userId);
  await handle.db.insert(users).values({ id: userId, name: "Priya Nair", email: `access-${runTag}-${counter}@starship.test`, emailVerified: true });
  await handle.db.insert(workspaceMembers).values({ id: memberId, workspaceId: "a", userId, role: "editor" });
});

const ok = async (method: "PATCH" | "PUT" | "DELETE", url: string, payload?: object) => {
  const response = await asOwnerA(method, url, payload);
  expect(response.statusCode, response.body).toBe(200);
};
const makeClient = async () => {
  await handle.db
    .update(workspaceMembers)
    .set({ role: "client_reviewer", clientId: "client-a" })
    .where(eq(workspaceMembers.id, memberId));
  await handle.db
    .insert(clientProjectAccess)
    .values({ id: `grant-access-${runTag}-${counter}`, workspaceId: "a", clientId: "client-a", memberId, projectId: "project-a" });
};

describe("member.access_changed", () => {
  it("PATCH /members/:id/role: role_changed, in the transaction and after commit", async () => {
    await ok("PATCH", `/members/${memberId}/role`, { role: "scriptwriter" });
    const [row] = await accessEvents(memberId);
    expect(row).toMatchObject({ aggregateType: "workspace_member", payload: { userId, change: "role_changed", projectIds: [] } });
    const [member] = await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.id, memberId));
    expect(row!.aggregateSeq).toBe(member!.permissionEpoch);
    await settle();
    const events = seenFor(userId);
    expect(events.length).toBeGreaterThan(0);
    expect(events).toEqual([{ event: { workspaceId: "a", userId, change: "role_changed", projectIds: [] }, committed: true }]);
  });

  it("DELETE /members/:id: removed", async () => {
    await ok("DELETE", `/members/${memberId}`);
    expect((await accessEvents(memberId)).map((row) => row.payload)).toEqual([{ userId, change: "removed", projectIds: [] }]);
    await settle();
    const events = seenFor(userId);
    expect(events.length).toBeGreaterThan(0);
    expect(events.map((s) => [s.event.change, s.committed])).toEqual([["removed", true]]);
  });

  it("PUT /members/:id/client-access: grant_removed names the projects that went", async () => {
    await makeClient();
    await ok("PUT", `/members/${memberId}/client-access`, { projectIds: [] });
    expect((await accessEvents(memberId)).map((row) => row.payload)).toEqual([
      { userId, change: "grant_removed", projectIds: ["project-a"] },
    ]);
    await settle();
    const events = seenFor(userId);
    expect(events.length).toBeGreaterThan(0);
    expect(events.map((s) => s.event.change)).toEqual(["grant_removed"]);
    // Keeping every grant removes nothing, so says nothing.
    seen = [];
    await ok("PUT", `/members/${memberId}/client-access`, { projectIds: [] });
    await settle();
    expect(await accessEvents(memberId)).toHaveLength(1);
    expect(seenFor(userId)).toEqual([]);
  });

  it("PUT /projects/:id/member-assignments: only removing an assignment says anything", async () => {
    await ok("PUT", "/projects/project-a/member-assignments", { memberId, assigned: true });
    expect(await accessEvents(memberId)).toHaveLength(0);
    await ok("PUT", "/projects/project-a/member-assignments", { memberId, assigned: false });
    expect((await accessEvents(memberId)).map((row) => row.payload)).toEqual([
      { userId, change: "assignment_removed", projectIds: ["project-a"] },
    ]);
    await settle();
    const events = seenFor(userId);
    expect(events.length).toBeGreaterThan(0);
    expect(events.map((s) => [s.event.change, s.event.projectIds, s.committed])).toEqual([["assignment_removed", ["project-a"], true]]);
    expect(await handle.db.select().from(projectMemberAssignments).where(eq(projectMemberAssignments.memberId, memberId))).toHaveLength(0);
  });

  it("PUT /projects/:id/client-access: only removing a grant says anything", async () => {
    await makeClient();
    await ok("PUT", "/projects/project-a/client-access", { memberId, granted: true });
    expect(await accessEvents(memberId)).toHaveLength(0);
    await ok("PUT", "/projects/project-a/client-access", { memberId, granted: false });
    expect((await accessEvents(memberId)).map((row) => row.payload)).toEqual([
      { userId, change: "grant_removed", projectIds: ["project-a"] },
    ]);
    await settle();
    const events = seenFor(userId);
    expect(events.length).toBeGreaterThan(0);
    expect(events.map((s) => s.event.change)).toEqual(["grant_removed"]);
  });

  it("PATCH /projects/:id moving to another client: every grant holder of the old client", async () => {
    const projectId = `project-access-${runTag}-${counter}`;
    await handle.db.insert(projects).values({ id: projectId, workspaceId: "a", name: "Spring Launch", clientId: "client-a" });
    await handle.db
      .update(workspaceMembers)
      .set({ role: "client_reviewer", clientId: "client-a" })
      .where(eq(workspaceMembers.id, memberId));
    await handle.db
      .insert(clientProjectAccess)
      .values({ id: `grant-access-p-${runTag}-${counter}`, workspaceId: "a", clientId: "client-a", memberId, projectId });
    await ok("PATCH", `/projects/${projectId}`, { clientId: "client-a2" });
    expect((await accessEvents(memberId)).map((row) => row.payload)).toEqual([
      { userId, change: "grant_removed", projectIds: [projectId] },
    ]);
    await settle();
    const events = seenFor(userId).filter((s) => s.event.projectIds.includes(projectId));
    expect(events.length).toBeGreaterThan(0);
    expect(events.map((s) => [s.event.userId, s.event.change])).toEqual([[userId, "grant_removed"]]);

    // Renaming it says nothing.
    seen = [];
    await ok("PATCH", `/projects/${projectId}`, { name: "Spring Launch 2" });
    await settle();
    expect(seenFor(userId)).toEqual([]);
  });

  it("DELETE /me: removed, for each workspace the account was in", async () => {
    const email = `me-${runTag}-${counter}@starship.test`;
    await app.inject({ method: "POST", url: "/api/auth/sign-up/email", headers: { origin: "http://localhost:3000" }, payload: { name: "Priya", email, password: PASSWORD } });
    const [leaver] = await handle.db.select().from(users).where(eq(users.email, email));
    expect(leaver).toBeDefined();
    ownedUserIds.add(leaver!.id);
    const leaverMember = `member-leaver-${runTag}-${counter}`;
    const leaverMemberB = `member-leaver-b-${runTag}-${counter}`;
    await handle.db.update(users).set({ emailVerified: true }).where(eq(users.id, leaver!.id));
    await handle.db.insert(workspaceMembers).values({ id: leaverMember, workspaceId: "a", userId: leaver!.id, role: "editor" });
    await handle.db.insert(workspaceMembers).values({ id: leaverMemberB, workspaceId: "b", userId: leaver!.id, role: "editor" });
    const signIn = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: "http://localhost:3000" },
      payload: { email, password: PASSWORD },
    });
    const cookie = [signIn.headers["set-cookie"] ?? []].flat().map((entry) => entry.split(";")[0]).join("; ");
    const deleted = await app.inject({ method: "DELETE", url: "/api/v1/me", headers: { origin: "http://localhost:3000", cookie } });
    expect(deleted.statusCode, deleted.body).toBe(200);
    for (const member of [leaverMember, leaverMemberB]) {
      expect((await accessEvents(member)).map((row) => row.payload)).toEqual([
        { userId: leaver!.id, change: "removed", projectIds: [] },
      ]);
    }
    await settle();
    const events = seenFor(leaver!.id, ["a", "b"]);
    expect(events.length).toBeGreaterThan(0);
    expect(events.map((s) => [s.event.workspaceId, s.event.userId, s.event.change]).sort()).toEqual([
      ["a", leaver!.id, "removed"],
      ["b", leaver!.id, "removed"],
    ]);
  });

  it("a command that rolls back writes no event and publishes nothing", async () => {
    const owners = await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.role, "agency_owner"));
    const only = owners.find((m) => m.workspaceId === "a")!;
    ownedUserIds.add(only.userId);
    const response = await asOwnerA("PATCH", `/members/${only.id}/role`, { role: "editor" });
    expect(response.statusCode).toBe(409);
    expect(response.json<{ code: string }>().code).toBe("LAST_OWNER_PROTECTED");
    await settle();
    expect(await accessEvents(only.id)).toHaveLength(0);
    expect(seenFor(only.userId)).toEqual([]);
  });
});
