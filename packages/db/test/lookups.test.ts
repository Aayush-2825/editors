import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  findInvitationById,
  findNotificationPreferencesByToken,
  findPendingInvitationByEmail,
  findShareLinkByTokenHash,
  findWorkspaceBySlug,
  listMembershipsForUser,
  resolveTenantContext,
} from "../src/lookups.js";
import { provisionWorkspace } from "../src/repository/global.js";
import {
  invitations,
  notificationPreferences,
  shareLinks,
  users,
  workspaceMembers,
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
  await db
    .insert(shareLinks)
    .values({ id: "s1", workspaceId: "a", tokenHash: "hash-1", scope: "video" });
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

  it("leaves no workspace behind when the work fails", async () => {
    const { db } = database.handle;
    await expect(
      provisionWorkspace(db, { id: "half", name: "Half", slug: "half" }, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await findWorkspaceBySlug(db, "half")).toBeNull();
  });
});
