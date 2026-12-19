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
import { inOrder } from "../test/in-order.js";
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

  const offer = () => create("owner", { clientId: "client-a", grantClientContacts: true });
  const remove = () => as("owner", "DELETE", "/members/m-client2");
  const held = { table: "workspace_members", id: "m-client2" } as const;
  const restore = () =>
    handle.db
      .insert(workspaceMembers)
      .values({ id: "m-client2", workspaceId: "a", userId: ids.client2, role: "client_reviewer", clientId: "client-a" })
      .onConflictDoNothing();
  const grantsOfRemoved = (projectId: string) =>
    handle.db
      .select()
      .from(clientProjectAccess)
      .where(and(eq(clientProjectAccess.memberId, "m-client2"), eq(clientProjectAccess.projectId, projectId)));

  it("grants nothing to a contact whose removal got there first", async () => {
    await restore();
    const [removed, created] = await inOrder(held, remove, offer);
    expect(removed.statusCode, removed.body).toBe(200);
    expect(created.statusCode, created.body).toBe(201);
    expect(json(created).grantedContacts).toBe(1);
    expect(await grantsOfRemoved(json(created).project.id)).toEqual([]);
  });

  it("takes the grant away again when the removal waited for the new project", async () => {
    await restore();
    const [created, removed] = await inOrder(held, offer, remove);
    expect(created.statusCode, created.body).toBe(201);
    expect(removed.statusCode, removed.body).toBe(200);
    expect(json(created).grantedContacts).toBe(2);
    expect(await grantsOfRemoved(json(created).project.id)).toEqual([]);
  });
});
