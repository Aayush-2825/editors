/**
 * The share registry (B6-PLAN §5.4): where every link of the workspace can be
 * found, copied again, changed and judged. Owners and project managers only.
 */
import { randomUUID } from "node:crypto";
import { loadShareTokens } from "@repo/commands";
import {
  and, auditLogs, deliverables, emailDeliveries, eq, guestIdentities, guestSessions, outboxEvents, shareLinks, users, versions, workspaces,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyzeTestDatabase, app, handle } from "../test/fixtures.js";
import { Browser, makeLink, sha256 } from "../test/guest-browser.js";
import { inOrder } from "../test/in-order.js";
import { queriesOf } from "../test/queries.js";
import { as, ids, json, startReviewsHarness, stopHarness, world, type Who } from "../test/reviews-harness.js";

beforeAll(startReviewsHarness, 90_000);
afterAll(stopHarness);

const keyId = loadShareTokens().currentKeyId;
const linkRow = async (id: string) => (await handle.db.select().from(shareLinks).where(eq(shareLinks.id, id)))[0]!;
const codeOf = (response: { statusCode: number; body: string }) => [response.statusCode, (JSON.parse(response.body) as { code?: string }).code];
const get = (who: Who, path = "", query = "") => as(who, "GET", `/share-links${path}${query}`);
const patch = (who: Who, id: string, body: object) => as(who, "PATCH", `/share-links/${id}`, { expectedRowVersion: 0, ...body });
const audits = (id: string, action: string) =>
  handle.db.select().from(auditLogs).where(and(eq(auditLogs.targetId, id), eq(auditLogs.action, action)));

const RACED = "0b8f2f0e-6a5e-4c39-9f0c-5d1f6f0f7a11";
/** As links from before B6a store it. */
const sha256Passcode = (passcode: string) => sha256(`${RACED}:${passcode}`);

/** A link whose address can be written again. */
async function made(over: Partial<typeof shareLinks.$inferInsert> = {}) {
  const id = over.id ?? randomUUID();
  const token = loadShareTokens().token(id, keyId)!;
  await handle.db.insert(shareLinks).values({
    id, workspaceId: "a", tokenHash: sha256(token), tokenKeyId: keyId, scopeType: "project", projectId: "project-a", createdById: ids.pm, ...over,
  });
  return { id, token };
}
async function guest(shareLinkId: string, email: string, sessions: { name: string; verified?: boolean }[]) {
  const id = randomUUID();
  await handle.db.insert(guestIdentities).values({ id, workspaceId: "a", shareLinkId, email, displayName: "First typed", lastSeenAt: sessions.length > 0 ? new Date() : null });
  for (const [n, { name, verified }] of sessions.entries()) {
    const createdAt = new Date(Date.now() - 60_000 + n);
    await handle.db.insert(guestSessions).values({
      id: randomUUID(), workspaceId: "a", shareLinkId, guestIdentityId: id, displayName: name, tokenHash: randomUUID(), createdAt,
      verifiedAt: verified ? new Date() : null, expiresAt: new Date(Date.now() + 86_400_000),
    });
  }
}
const mail = (shareLinkId: string, recipient: string, status: "sent" | "failed" | "unknown" | "suppressed", at: number) =>
  handle.db.insert(emailDeliveries).values({ id: randomUUID(), workspaceId: "a", shareLinkId, recipientKind: "email", recipient, template: "guest_code", status, createdAt: new Date(at) });

describe("the list", () => {
  it("says what each link shows, who made it, who came and what did not arrive", async () => {
    const w = await world();
    const { id } = await made({ scopeType: "deliverable", projectId: null, deliverableId: w.deliverableId, label: "For Gina", passcodeHash: "x", passcodeAlgo: "argon2id" });
    await guest(id, "gina@client.test", [{ name: "Gina" }]);
    await guest(id, "never@client.test", []);
    await mail(id, "gina@client.test", "failed", 1000);
    await mail(id, "gus@client.test", "failed", 1000);
    await mail(id, "gus@client.test", "sent", 2000);
    await mail(id, "gil@client.test", "unknown", 1000);
    const item = (json(await get("pm")).shareLinks as { id: string }[]).find((row) => row.id === id);
    const [pm] = await handle.db.select().from(users).where(eq(users.id, ids.pm));
    expect(item).toEqual({
      id, scope: "video", mode: "review", assetId: w.deliverableId, projectId: null, folderName: null, hasPasscode: true, expiresAt: null,
      canComment: true, canApprove: false, canDownload: false, revokedAt: null, rowVersion: 0, createdAt: expect.any(String),
      label: "For Gina", target: { type: "deliverable", name: "Hero", projectId: "project-a", projectName: expect.any(String) },
      status: "active", createdBy: pm!.name, lastOpenedAt: null, guestCount: 1, undeliveredCount: 2,
      _perm: { actions: ["view", "share_link_revoke"], rowVersion: 0 },
    });
  });

  it("filters by status and by what is shared, each row by its own status", async () => {
    const w = await world();
    const day = 86_400_000;
    const links = {
      active: (await made()).id,
      lasting: (await made({ expiresAt: new Date(Date.now() + day) })).id,
      expired: (await made({ expiresAt: new Date(Date.now() - day) })).id,
      revoked: (await made({ status: "revoked", revokedAt: new Date(), expiresAt: new Date(Date.now() - day) })).id,
      folder: (await made({ scopeType: "folder", folderName: "Reels" })).id,
      video: (await made({ scopeType: "deliverable", deliverableId: w.deliverableId })).id,
    };
    const named = async (query: string) => {
      const response = await get("pm", "", `?limit=100&${query}`);
      expect(response.statusCode, response.body).toBe(200);
      const found = new Set((json(response).shareLinks as { id: string }[]).map((row) => row.id));
      return Object.entries(links).filter(([, id]) => found.has(id)).map(([name]) => name);
    };
    expect(await named("status=active")).toEqual(["active", "lasting", "folder", "video"]);
    expect(await named("status=expired")).toEqual(["expired"]);
    expect(await named("status=revoked")).toEqual(["revoked"]);
    expect(await named("scopeType=folder")).toEqual(["folder"]);
    expect(await named("scopeType=deliverable&projectId=project-a")).toEqual(["video"]);
    expect(await named("scopeType=project&status=active")).toEqual(["active", "lasting"]);
    expect((await get("pm", "", "?status=open")).statusCode).toBe(400);
  });
});

describe("one link", () => {
  it("lists the guests who came, by the name of the session that proved the address", async () => {
    const { id } = await made();
    await guest(id, "gina@client.test", [{ name: "Gina", verified: true }, { name: "Not Gina" }]);
    await guest(id, "gus@client.test", [{ name: "Gus" }, { name: "Gustav" }]);
    await guest(id, "never@client.test", []);
    await mail(id, "never@client.test", "failed", 1000);
    const response = await get("owner", `/${id}`);
    expect(response.statusCode, response.body).toBe(200);
    const { shareLink } = json(response);
    expect(shareLink).toMatchObject({ id, guestCount: 2, undelivered: ["never@client.test"], undeliveredCount: 1 });
    expect((shareLink.guests as { email: string }[]).sort((a, b) => (a.email < b.email ? -1 : 1))).toEqual([
      { name: "Gina", email: "gina@client.test", verified: true, lastSeenAt: expect.any(String) },
      { name: "Gustav", email: "gus@client.test", verified: false, lastSeenAt: expect.any(String) },
    ]);
  });

  it("the address, to copy, is audited, and links from before cannot give one", async () => {
    const { id, token } = await made();
    const response = await get("pm", `/${id}/url`);
    expect([response.statusCode, json(response)]).toEqual([200, { url: `http://studio-a.localhost:3000/share/${token}` }]);
    expect(await audits(id, "share_link.url_copied")).toMatchObject([{ actorUserId: ids.pm, targetType: "share_link" }]);
    expect(JSON.stringify(await audits(id, "share_link.url_copied"))).not.toContain(token);

    const old = await made({ tokenKeyId: null });
    const refused = await get("pm", `/${old.id}/url`);
    expect([...codeOf(refused), json(refused).message]).toEqual([
      409, "LINK_URL_UNAVAILABLE", "This link was made before links could be copied again. Create a new one.",
    ]);
    expect(await audits(old.id, "share_link.url_copied")).toEqual([]);
  });

  it("no read of the registry holds a token, its hash or its key", async () => {
    const { id, token } = await made({ passcodeHash: "stored-passcode-hash", passcodeAlgo: "argon2id" });
    for (const { statusCode, body } of [await get("pm"), await get("pm", `/${id}`), await patch("pm", id, { label: "L" })]) {
      expect(statusCode, body).toBe(200);
      expect(body).toContain(id);
      for (const secret of [token, sha256(token), "stored-passcode-hash", "tokenKeyId", "tokenHash"]) expect(body).not.toContain(secret);
    }
  });
});

describe("changing a link", () => {
  it("its name, end and rights, at once and audited", async () => {
    const { id } = await made();
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
    const response = await patch("pm", id, { label: "  Launch cut ", expiresAt, canComment: false, canApprove: true, canDownload: true });
    expect(response.statusCode, response.body).toBe(200);
    expect(json(response).shareLink).toMatchObject({ id, label: "Launch cut", expiresAt, canComment: false, canApprove: true, canDownload: true, rowVersion: 1 });
    expect(await audits(id, "share_link.updated")).toMatchObject([
      { actorUserId: ids.pm, metadata: { changed: ["label", "canComment", "canApprove", "canDownload", "expiresAt"] } },
    ]);
    expect(json(await patch("pm", id, { expectedRowVersion: 1, label: null, expiresAt: null })).shareLink).toMatchObject({ label: null, expiresAt: null });
  });

  it("refuses an old copy, a revoked link, nothing to change and what cannot change", async () => {
    const { id } = await made();
    await patch("pm", id, { label: "One" });
    const stale = await patch("pm", id, { label: "Two" });
    expect(codeOf(stale)).toEqual([409, "STALE_RESOURCE"]);
    expect(stale.body).not.toMatch(/tokenHash|passcodeHash|tokenKeyId/);
    const { id: gone } = await made({ status: "revoked", revokedAt: new Date() });
    expect(codeOf(await patch("pm", gone, { label: "Back" }))).toEqual([409, "INVALID_TRANSITION"]);
    for (const body of [{}, { projectId: "project-b" }, { label: "" }, { label: "x".repeat(121) }, { passcode: "123" }, { expiresAt: "2020-01-01T00:00:00Z" }]) {
      expect((await patch("pm", id, { expectedRowVersion: 1, ...body })).statusCode, JSON.stringify(body)).toBe(400);
    }
    expect(await linkRow(id)).toMatchObject({ label: "One", rowVersion: 1 });
  });

  it("an expired link opens again when its end is moved", async () => {
    const { id, token } = await made({ expiresAt: new Date(Date.now() - 1000) });
    const visitor = new Browser();
    expect((await visitor.view(token)).statusCode).toBe(410);
    expect((await patch("pm", id, { expiresAt: null })).statusCode).toBe(200);
    expect((await visitor.view(token)).statusCode).toBe(200);
  });

  it("a new passcode is asked of everyone, those already in too; taking it away asks nobody", async () => {
    const { id, token } = await made();
    const visitor = new Browser();
    const who = { name: "Gina", email: "gina@client.test" };
    expect((await visitor.enter(token, who)).statusCode).toBe(200);
    expect((await patch("pm", id, { passcode: "4321" })).statusCode).toBe(200);
    expect((await linkRow(id)).passcodeHash).toMatch(/^\$argon2id\$/);
    expect(json(await visitor.view(token))).toMatchObject({ requiresPasscode: true, deliverables: [] });
    expect((await visitor.enter(token, { ...who, passcode: "4322" })).statusCode).toBe(403);
    expect((await visitor.enter(token, { ...who, passcode: "4321" })).statusCode).toBe(200);

    expect((await patch("pm", id, { expectedRowVersion: 1, passcode: null })).statusCode).toBe(200);
    expect(await linkRow(id)).toMatchObject({ passcodeHash: null, passcodeAlgo: null });
    expect(json(await visitor.view(token)).guest).toMatchObject({ name: "Gina" });
    const [audit] = await audits(id, "share_link.updated");
    expect(JSON.stringify(audit!.metadata)).not.toMatch(/4321|argon2/);
  });

  it.each<[string, Partial<typeof shareLinks.$inferInsert>, string | undefined]>([
    ["the old passcode", { passcodeHash: sha256Passcode("1234"), passcodeAlgo: "sha256" }, "1234"],
    ["none, when there was none", {}, undefined],
  ])("a guest who was let in with %s while the passcode changed is asked again", async (_what, over, passcode) => {
    const { id, token } = await made({ id: RACED, ...over });
    const visitor = new Browser();
    const enter = (typed?: string) => visitor.enter(token, { name: "Gina", email: "gina@client.test", passcode: typed });
    const held = { table: "share_links", id } as const;
    const [changed, entered] = await inOrder(held, () => patch("pm", id, { passcode: "4321" }), () => enter(passcode));
    expect([changed.statusCode, ...codeOf(entered)], entered.body).toEqual([200, 403, "INVALID_PASSCODE"]);
    expect(await handle.db.select().from(guestSessions).where(eq(guestSessions.shareLinkId, id))).toEqual([]);

    // With the new passcode in hand before the change is saved, nobody is turned away.
    const [again, early] = await inOrder(held, () => patch("pm", id, { expectedRowVersion: 1, passcode: null }), () => enter("4321"));
    expect([again.statusCode, early.statusCode], early.body).toEqual([200, 200]);
    await handle.db.delete(shareLinks).where(eq(shareLinks.id, id));
  });

  it.each([["the entry", true], ["stopping the mails", false]])("a guest's first entry and stopping their mails, %s first: both happen", async (_who, entryFirst) => {
    const { id, token } = await made();
    const deliveryId = randomUUID();
    await handle.db.insert(emailDeliveries).values({
      id: deliveryId, workspaceId: "a", shareLinkId: id, recipientKind: "email", recipient: "gina@client.test", template: "guest_code", status: "sent",
    });
    const enter = () => new Browser().enter(token, { name: "Gina", email: "gina@client.test" });
    const stop = () => app.inject({ method: "POST", url: `/api/v1/notifications/unsubscribe/${loadShareTokens().stopEmailsToken(deliveryId)}` });
    const held = { table: "share_links", id } as const;
    const answers = await (entryFirst ? inOrder(held, enter, stop) : inOrder(held, stop, enter));
    expect(answers.map((answer) => answer.statusCode), answers.map((answer) => answer.body).join()).toEqual([200, 200]);
    const [identity] = await handle.db.select().from(guestIdentities).where(eq(guestIdentities.shareLinkId, id));
    expect(identity).toMatchObject({ emailsStoppedAt: expect.any(Date), lastSeenAt: expect.any(Date) });
  });

  it.each([["the change", true], ["the revoke", false]])("and its revoke, %s first: one of them is told", async (_who, changeFirst) => {
    const { id } = await made();
    const change = () => patch("pm", id, { label: "New" });
    const revoke = () => as("pm", "DELETE", `/share-links/${id}`, { expectedRowVersion: 0 });
    const held = { table: "share_links", id } as const;
    const [first, second] = await (changeFirst ? inOrder(held, change, revoke) : inOrder(held, revoke, change));
    expect(first.statusCode, first.body).toBe(200);
    expect(codeOf(second)).toEqual([409, "STALE_RESOURCE"]);
  });
});

describe("who may", () => {
  it("owners and project managers of this workspace, nobody else", async () => {
    const { id } = await made();
    const { id: other } = await makeLink({ workspaceId: "b", deliverableId: null, scopeType: "project", projectId: "project-b" });
    for (const who of ["editor", "writer", "client"] as const) {
      for (const response of [await get(who), await get(who, `/${id}`), await get(who, `/${id}/url`), await patch(who, id, { label: "Mine" })]) {
        expect(response.statusCode, `${who} ${response.body}`).toBe(403);
      }
    }
    for (const response of [await get("pm", `/${other}`), await get("pm", `/${other}/url`), await patch("pm", other, { label: "x" })]) expect(response.statusCode).toBe(404);
    expect(await linkRow(id)).toMatchObject({ label: null, rowVersion: 0 });
  });

  it("a read-only workspace can be looked at, and hands out no address and takes no change", async () => {
    const { id } = await made();
    const status = (to: "active" | "read_only") => handle.db.update(workspaces).set({ status: to }).where(eq(workspaces.id, "a"));
    await status("read_only");
    try {
      expect([(await get("pm")).statusCode, (await get("pm", `/${id}`)).statusCode]).toEqual([200, 200]);
      for (const refused of [await get("pm", `/${id}/url`), await patch("pm", id, { label: "x" })]) {
        expect([refused.statusCode, json(refused).reason]).toEqual([403, "read_only"]);
      }
    } finally {
      await status("active");
    }
    expect([await linkRow(id), await audits(id, "share_link.url_copied")]).toMatchObject([{ rowVersion: 0 }, []]);
  });
});

describe("last opened", () => {
  it("is noted when someone sees the work, at most every five minutes, and is no change of the link", async () => {
    const { id, token } = await made();
    const visitor = new Browser();
    await visitor.view(token);
    const first = (await linkRow(id)).lastOpenedAt!;
    expect(Date.now() - first.getTime()).toBeLessThan(10_000);
    await visitor.view(token);
    expect((await linkRow(id)).lastOpenedAt).toEqual(first);
    await handle.db.update(shareLinks).set({ lastOpenedAt: new Date(Date.now() - 301_000) }).where(eq(shareLinks.id, id));
    await visitor.view(token);
    expect(Date.now() - (await linkRow(id)).lastOpenedAt!.getTime()).toBeLessThan(10_000);
    expect((await linkRow(id)).rowVersion).toBe(0);

    const locked = await made({ passcodeHash: "x", passcodeAlgo: "argon2id" });
    await visitor.view(locked.token);
    expect((await linkRow(locked.id)).lastOpenedAt).toBeNull();
    expect(await handle.db.select().from(outboxEvents).where(eq(outboxEvents.aggregateId, id))).toEqual([]);
  });
});

describe("query counts", () => {
  it("1 or 50 links, and 1 or 50 guests, take the same number of queries", async () => {
    const one = randomUUID();
    await handle.db.insert(deliverables).values({ id: one, workspaceId: "a", projectId: "project-a", name: "Counted" });
    await handle.db.insert(versions).values({ id: randomUUID(), workspaceId: "a", deliverableId: one, versionNumber: 1, originalKey: "a/c.mp4", uploadedBy: ids.editor });
    const few = await made({ scopeType: "folder", folderName: "Few" });
    const many = await made({ scopeType: "folder", folderName: "Many" });
    await guest(few.id, "g0@client.test", [{ name: "G" }]);
    for (let n = 0; n < 50; n += 1) {
      await made({ scopeType: "deliverable", deliverableId: one });
      await guest(many.id, `g${n}@client.test`, [{ name: `G${n}` }]);
    }
    await analyzeTestDatabase();
    const count = (path: string, query: string, rows: number, of: (body: Record<string, never>) => unknown[]) =>
      queriesOf(async () => {
        const response = await get("pm", path, query);
        expect(of(json(response) as Record<string, never>)).toHaveLength(rows);
      });
    type Listed = { shareLinks: unknown[]; shareLink: { guests: unknown[] } };
    const [listed, guests] = [(body: unknown) => (body as Listed).shareLinks, (body: unknown) => (body as Listed).shareLink.guests];
    const list = await count("", "?limit=1&scopeType=deliverable", 1, listed);
    expect(list).toBeGreaterThan(0);
    expect(await count("", "?limit=50&scopeType=deliverable", 50, listed)).toBe(list);
    const detail = await count(`/${few.id}`, "", 1, guests);
    expect(detail).toBeGreaterThan(0);
    expect(await count(`/${many.id}`, "", 50, guests)).toBe(detail);
  });
});
