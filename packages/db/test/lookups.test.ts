import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  findBillingWebhookEvent,
  findInvitationById,
  findNotificationPreferencesByToken,
  findPendingInvitationByEmail,
  findScriptWorkspace,
  findShareLinkByTokenHash,
  findWorkspaceBySlug,
  listMembershipsForUser,
  listWorkspaceIds,
  recordBillingWebhookEvent,
  resolveTenantContext,
  sumBilledStorageByWorkspace,
} from "../src/lookups.js";
import { provisionWorkspace } from "../src/repository/global.js";
import {
  invitations,
  notificationPreferences,
  deliverables,
  projects,
  scripts,
  shareLinks,
  users,
  versions as versionsTable,
  workspaceMembers,
  workspaceResources,
  workspaces,
} from "../src/testing.js";
import { createTempDatabase } from "./temp-database.js";

let database: Awaited<ReturnType<typeof createTempDatabase>>;

beforeAll(async () => {
  database = await createTempDatabase("lookups");
  const { db } = database.handle;
  await db.insert(workspaces).values({ id: "a", name: "A", slug: "a" });
  await db.insert(users).values({ id: "u1", name: "Maya", email: "maya@starship.test" });
  const day = 24 * 60 * 60 * 1000;
  const invite = (
    id: string,
    email: string,
    status: "pending" | "accepted",
    expiresInMs: number,
  ) => ({
    id,
    workspaceId: "a",
    email,
    role: "editor" as const,
    status,
    inviterId: "u1",
    expiresAt: new Date(Date.now() + expiresInMs),
  });
  await db.insert(invitations).values([
    invite("i1", "open@starship.test", "pending", day),
    invite("i2", "expired@starship.test", "pending", -day),
    invite("i3", "used@starship.test", "accepted", day),
  ]);
  await db
    .insert(workspaceMembers)
    .values({ id: "m1", workspaceId: "a", userId: "u1", role: "editor" });
  await db.insert(projects).values({ id: "p-shared", workspaceId: "a", name: "Shared" });
  await db.insert(shareLinks).values({
    id: "s1",
    workspaceId: "a",
    tokenHash: "hash-1",
    scopeType: "project",
    projectId: "p-shared",
  });
  await db
    .insert(notificationPreferences)
    .values({ id: "p1", workspaceId: "a", userId: "u1", unsubscribeToken: "token-1" });
}, 60_000);

afterAll(async () => {
  await database?.drop();
});

describe("findPendingInvitationByEmail", () => {
  it("returns only the workspace of a pending, unexpired invitation", async () => {
    const { db } = database.handle;
    expect(await findPendingInvitationByEmail(db, "open@starship.test")).toEqual({
      workspaceId: "a",
    });
    for (const email of ["expired@starship.test", "used@starship.test", "none@starship.test"]) {
      expect(await findPendingInvitationByEmail(db, email)).toBeNull();
    }
  });
});

describe("lookups used before the workspace is known", () => {
  it("return ids and the workspace, or null", async () => {
    const { db } = database.handle;
    expect(await findWorkspaceBySlug(db, " A ")).toEqual({ workspaceId: "a", status: "active" });
    expect(await findShareLinkByTokenHash(db, "hash-1")).toEqual({ id: "s1", workspaceId: "a" });
    expect(await findInvitationById(db, "i1")).toEqual({ workspaceId: "a" });
    expect(await findNotificationPreferencesByToken(db, "token-1")).toEqual({
      id: "p1",
      workspaceId: "a",
    });
    expect(await findWorkspaceBySlug(db, "nope")).toBeNull();
    expect(await findShareLinkByTokenHash(db, "nope")).toBeNull();
    expect(await findInvitationById(db, "nope")).toBeNull();
    expect(await findNotificationPreferencesByToken(db, "nope")).toBeNull();
  });

  it("builds a tenant context only for a member of the named workspace", async () => {
    const { db } = database.handle;
    expect(await resolveTenantContext(db, { userId: "u1", workspaceSlug: "a" })).toMatchObject({
      workspaceId: "a",
      role: "editor",
    });
    await db.insert(users).values({ id: "u2", name: "Jon", email: "jon@starship.test" });
    expect(await resolveTenantContext(db, { userId: "u2", workspaceSlug: "a" })).toBeNull();
  });
});

describe("lookups for jobs, collaboration and the platform console", () => {
  beforeAll(async () => {
    const { db } = database.handle;
    await db.insert(workspaces).values({ id: "b", name: "B", slug: "b" });
    await db.insert(scripts).values({ id: "sc1", workspaceId: "a", title: "Draft" });
    for (const ws of ["a", "b"]) {
      await db.insert(projects).values({ id: `p-${ws}`, workspaceId: ws, name: "Film" });
      await db
        .insert(deliverables)
        .values({ id: `as-${ws}`, workspaceId: ws, projectId: `p-${ws}`, name: "Cut" });
    }
    const version = (ws: string, n: number, key: string, bytes: number) => ({
      id: `v-${ws}-${n}`,
      workspaceId: ws,
      deliverableId: `as-${ws}`,
      versionNumber: n,
      originalKey: key,
      sizeBytes: bytes,
      uploadedBy: "u1",
    });
    await db
      .insert(versionsTable)
      .values([
        version("a", 1, "a/one.mp4", 100),
        version("a", 2, "a/two.mp4", 50),
        version("a", 3, "a/previews/720p.mp4", 999),
        version("b", 1, "b/one.mp4", 7),
      ]);
    await db.insert(workspaceResources).values({
      id: "res-a",
      workspaceId: "a",
      title: "LUT pack",
      fileName: "luts.zip",
      url: "https://files.starship.test/luts.zip",
      sizeBytes: 20,
    });
  });

  it("lists every workspace id and nothing else", async () => {
    const ids = await listWorkspaceIds(database.handle.db);
    expect(ids).toEqual(expect.arrayContaining([{ workspaceId: "a" }, { workspaceId: "b" }]));
  });

  it("names only the workspace of a script", async () => {
    const { db } = database.handle;
    expect(await findScriptWorkspace(db, "sc1")).toEqual({ workspaceId: "a" });
    expect(await findScriptWorkspace(db, "nope")).toBeNull();
  });

  it("totals billed storage per workspace, counting resources and keeping previews apart", async () => {
    const totals = await sumBilledStorageByWorkspace(database.handle.db);
    expect(totals.sort((x, y) => x.workspaceId.localeCompare(y.workspaceId))).toEqual([
      { workspaceId: "a", billedBytes: 170, previewBytes: 999 },
      { workspaceId: "b", billedBytes: 7, previewBytes: 0 },
    ]);
    expect(await sumBilledStorageByWorkspace(database.handle.db, "b")).toEqual([
      { workspaceId: "b", billedBytes: 7, previewBytes: 0 },
    ]);
  });

  it("finds a provider delivery only after it is recorded", async () => {
    const { db } = database.handle;
    expect(await findBillingWebhookEvent(db, "evt-1")).toBeNull();
    await recordBillingWebhookEvent(db, {
      provider: "stripe",
      eventId: "evt-1",
      workspaceId: "a",
      eventType: "invoice.paid",
      payload: {},
    });
    expect(await findBillingWebhookEvent(db, "evt-1")).toEqual({ workspaceId: "a" });
  });
});

describe("listMembershipsForUser", () => {
  it("returns only that person's memberships, with their workspace", async () => {
    const { db } = database.handle;
    expect(await listMembershipsForUser(db, "u1")).toEqual([
      expect.objectContaining({ id: "m1", workspaceId: "a", workspaceSlug: "a", role: "editor" }),
    ]);
    expect(await listMembershipsForUser(db, "nobody")).toEqual([]);
  });
});

describe("provisionWorkspace", () => {
  const member = { id: "m-new", userId: "u1", role: "agency_owner" as const };

  it("creates the workspace and writes its first rows into it", async () => {
    const { db } = database.handle;
    const workspaceId = await provisionWorkspace(db, { id: "new", name: "New", slug: "new" }, async (tx) => {
      await tx.insert(workspaceMembers).values(member);
      return tx.workspaceId;
    });
    expect(workspaceId).toBe("new");
    expect((await listMembershipsForUser(db, "u1")).map((m) => m.workspaceId).sort()).toEqual(["a", "new"]);
  });

  it("leaves no workspace or rows behind when the work fails part way", async () => {
    const { db } = database.handle;
    const before = await listMembershipsForUser(db, "u1");
    await expect(
      provisionWorkspace(db, { id: "half", name: "Half", slug: "half" }, async (tx) => {
        await tx.insert(workspaceMembers).values({ ...member, id: "m-half" });
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await listMembershipsForUser(db, "u1")).toEqual(before);
    expect(await findWorkspaceBySlug(db, "half")).toBeNull();
  });
});
