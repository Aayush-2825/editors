/**
 * B2c: a new client project may give that client's contacts access, only when asked.
 */
import {
  and,
  auditLogs,
  clientProjectAccess,
  clients,
  eq,
  projects,
  workspaceMembers,
  workspaces,
} from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handle } from "../test/fixtures.js";
import { as, ids, json, startReviewsHarness, stopHarness, type Who } from "../test/reviews-harness.js";

beforeAll(async () => {
  await startReviewsHarness();
  await handle.db.insert(clients).values({ id: "client-a2", workspaceId: "a", name: "Other client" });
}, 60_000);
afterAll(async () => {
  await stopHarness();
});
beforeEach(async () => {
  await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
  await handle.db.update(workspaceMembers).set({ clientId: "client-a" }).where(eq(workspaceMembers.id, "m-client2"));
});

const create = (who: Who, body: object) => as(who, "POST", "/projects", { name: "Spring campaign", ...body });
const grantsFor = (projectId: string) =>
  handle.db.select().from(clientProjectAccess).where(eq(clientProjectAccess.projectId, projectId));
const members = async (projectId: string) => (await grantsFor(projectId)).map((row) => row.memberId).sort();
const auditsFor = (projectId: string) =>
  handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, projectId));
const named = (name: string) => handle.db.select().from(projects).where(eq(projects.name, name));

describe("creating a client project", () => {
  it("grants nothing unless asked", async () => {
    const response = await create("pm", { clientId: "client-a" });
    expect(response.statusCode, response.body).toBe(201);
    expect(json(response).grantedContacts).toBe(0);
    expect(await members(json(response).project.id)).toEqual([]);
  });

  it.each(["owner", "pm"] as const)("%s grants exactly that client's contacts, with an audit row each", async (who) => {
    await handle.db.update(workspaceMembers).set({ clientId: "client-a2" }).where(eq(workspaceMembers.id, "m-client2"));
    const response = await create(who, { clientId: "client-a", grantClientContacts: true });
    expect(response.statusCode, response.body).toBe(201);
    expect(json(response).grantedContacts).toBe(1);
    const projectId = json(response).project.id as string;
    expect(await members(projectId)).toEqual(["m-client"]);
    expect((await grantsFor(projectId))[0]!.clientId).toBe("client-a");
    const audits = await auditsFor(projectId);
    expect(audits.map((row) => row.action).sort()).toEqual(["project.client_access_updated", "project.created"]);
    expect(audits.find((row) => row.action === "project.client_access_updated")!.metadata).toEqual({
      memberId: "m-client",
      granted: true,
    });
  });

  it("lets a granted contact open the project in the portal", async () => {
    const response = await create("pm", { clientId: "client-a", grantClientContacts: true });
    expect(json(response).grantedContacts).toBe(2);
    const portal = await as("client2", "GET", "/portal");
    expect(portal.statusCode, portal.body).toBe(200);
    expect(portal.body).toContain(json(response).project.id);
  });

  it("refuses the flag without a client, and stores nothing", async () => {
    const before = (await named("No client")).length;
    const response = await create("pm", { name: "No client", grantClientContacts: true });
    expect(response.statusCode, response.body).toBe(400);
    expect(json(response).code).toBe("CLIENT_REQUIRED");
    expect((await named("No client")).length).toBe(before);
  });

  it.each(["editor", "writer", "client"] as const)("is refused to %s", async (who) => {
    const response = await create(who, { name: `By ${who}`, clientId: "client-a", grantClientContacts: true });
    expect(response.statusCode, response.body).toBe(403);
    expect(await named(`By ${who}`)).toEqual([]);
  });

  it("counts each client's contacts in the client list", async () => {
    await handle.db.update(workspaceMembers).set({ clientId: "client-a2" }).where(eq(workspaceMembers.id, "m-client2"));
    const response = await as("pm", "GET", "/clients");
    expect(response.statusCode, response.body).toBe(200);
    const counts = Object.fromEntries(
      (json(response).clients as { id: string; contactCount: number }[]).map((row) => [row.id, row.contactCount]),
    );
    expect(counts).toEqual({ "client-a": 1, "client-a2": 1 });
  });

  it("never leaves a grant for a contact removed at the same time", async () => {
    const ROUNDS = 10;
    const outcomes = new Set<number>();
    for (let round = 0; round < ROUNDS; round += 1) {
      await handle.db
        .insert(workspaceMembers)
        .values({ id: "m-client2", workspaceId: "a", userId: ids.client2, role: "client_reviewer", clientId: "client-a" })
        .onConflictDoNothing();
      // Staggered both ways, so each side gets to the member row first in some rounds.
      const after = <T>(ms: number, run: () => PromiseLike<T>) => new Promise((done) => setTimeout(done, ms)).then(run);
      const lead = (round - ROUNDS / 2) * 6;
      const [created, removed] = await Promise.all([
        after(Math.max(0, -lead), () => create("owner", { clientId: "client-a", grantClientContacts: true })),
        after(Math.max(0, lead), () => as("owner", "DELETE", "/members/m-client2")),
      ]);
      expect(created.statusCode, created.body).toBe(201);
      expect(removed.statusCode, removed.body).toBe(200);
      outcomes.add(json(created).grantedContacts);
      const left = await handle.db
        .select()
        .from(clientProjectAccess)
        .where(and(eq(clientProjectAccess.memberId, "m-client2"), eq(clientProjectAccess.projectId, json(created).project.id)));
      expect(left).toEqual([]);
    }
    expect([...outcomes].every((count) => count === 1 || count === 2)).toBe(true);
    console.log(`client offer x removal: granted counts seen ${[...outcomes].sort().join(",")}`);
  });
});
