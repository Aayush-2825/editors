import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findPendingInvitationByEmail } from "../src/lookups.js";
import { invitations, users, workspaces } from "../src/testing.js";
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
