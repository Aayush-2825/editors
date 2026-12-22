/** `POST /share/:token/guest`: every guest has an identity, and entry is limited. */
import { createHash } from "node:crypto";
import { and, eq, guestIdentities, guestSessions } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, handle, startHarness, stopHarness } from "../test/fixtures.js";
import { NEW_GUESTS_PER_LINK_PER_HOUR } from "./commands/guests.js";

beforeAll(startHarness, 60_000);
afterAll(stopHarness);

let addresses = 0;
/** A new client address each time, unless one is given. */
const enter = (email: string, { token = "token-a", ip = `10.0.0.${++addresses}`, name = "Sam" } = {}) =>
  app.inject({
    method: "POST",
    url: `/api/v1/share/${token}/guest`,
    headers: { "x-forwarded-for": ip },
    payload: { name, email },
  });

const identities = (email: string) =>
  handle.db
    .select()
    .from(guestIdentities)
    .where(and(eq(guestIdentities.shareLinkId, "link-a"), eq(guestIdentities.email, email)));

/** The identity behind the session a `Set-Cookie` opened. */
const guestIdOf = async (setCookie: string) => {
  const token = setCookie.split(";")[0]!.split("=")[1]!;
  const [session] = await handle.db
    .select()
    .from(guestSessions)
    .where(eq(guestSessions.tokenHash, createHash("sha256").update(token).digest("hex")));
  return session!.guestIdentityId;
};

describe("guest entry", () => {
  it("creates one unverified identity and binds each session to it", async () => {
    const first = await enter("  Sam@Client.TEST ");
    expect(first.statusCode, first.body).toBe(200);
    const [identity] = await identities("sam@client.test");
    expect(identity).toMatchObject({ displayName: "Sam", verifiedAt: null });

    const cookie = String(first.headers["set-cookie"]);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(await guestIdOf(cookie)).toBe(identity!.id);

    const again = await enter("sam@client.test", { name: "Someone else" });
    expect(await guestIdOf(String(again.headers["set-cookie"]))).toBe(identity!.id);
    expect(await identities("sam@client.test")).toHaveLength(1);
  });

  it("rejects an address that is not an email", async () => {
    expect((await enter("not-an-email")).statusCode).toBe(400);
  });

  it("limits attempts from one address", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i += 1) {
      statuses.push((await enter("sam@client.test", { ip: "192.0.2.1" })).statusCode);
    }
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(200));
    expect(statuses[10]).toBe(429);
  });

  it("limits attempts on one link from many addresses", async () => {
    let limited = 0;
    for (let i = 0; i < 40; i += 1) {
      if ((await enter("sam@client.test")).statusCode === 429) limited += 1;
    }
    expect(limited).toBeGreaterThan(0);
    // Another link is not affected.
    expect((await enter("sam@client.test", { token: "token-b" })).statusCode).toBe(200);
  });

  it("stops admitting new addresses at the hourly cap, but not known ones", async () => {
    await handle.db.insert(guestIdentities).values(
      Array.from({ length: NEW_GUESTS_PER_LINK_PER_HOUR }, (_, i) => ({
        id: crypto.randomUUID(),
        workspaceId: "b",
        shareLinkId: "link-b",
        email: `guest-${i}@client.test`,
        displayName: "Guest",
      })),
    );

    const fresh = await enter("new@client.test", { token: "token-b" });
    expect(fresh.statusCode, fresh.body).toBe(429);
    expect(fresh.json()).toMatchObject({ code: "GUEST_LIMIT_REACHED" });
    expect((await enter("guest-0@client.test", { token: "token-b" })).statusCode).toBe(200);
  });
});
