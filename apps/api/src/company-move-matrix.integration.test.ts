/**
 * Who reads what once a project with an open client request and a published canvas has moved
 * from company A to company B: every kind of reader, against the request and the publication.
 */
import { canvasPublications, canvases, clientProjectAccess, clients, eq, generateId, shareLinks, users, versions, workspaceMembers } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, handle, inviteUser, PASSWORD } from "../test/fixtures.js";
import { Browser, makeLink } from "../test/guest-browser.js";
import { as, HEADERS, ids, open, startReviewsHarness, stopHarness, world, type Who } from "../test/reviews-harness.js";

const MESSAGE = "For company A only";
type Reader = "owner" | "pm" | "editor" | "writer" | "client of A" | "client of B" | "guest, live link" | "guest, revoked link" | "platform admin" | "signed out";
type Read = () => Promise<{ statusCode: number; body: string }>;

const readers = {} as Record<Reader, { request: Read; publication: Read }>;

beforeAll(async () => {
  await startReviewsHarness();
  await handle.db.insert(clients).values({ id: "client-a2", workspaceId: "a", name: "Company B" });
  await handle.db.update(workspaceMembers).set({ clientId: "client-a2" }).where(eq(workspaceMembers.id, "m-client2"));
  const w = await world();
  await handle.db.update(versions).set({ reviewStatus: "internal_approved" }).where(eq(versions.id, w.versionId));
  await open(w, "pm", { stage: "client", reviewers: [{ userId: ids.client }, { guestEmail: "gina@client.test" }], message: MESSAGE } as never);
  const at = "/projects/project-a";
  await as("pm", "POST", `${at}/canvas/items`, { items: [{ kind: "deliverable", ref: { id: w.deliverableId }, x: 0, y: 0, width: 100, height: 100 }] });
  expect((await as("pm", "POST", `${at}/canvas/publications`, {})).statusCode).toBe(201);
  const [publication] = await handle.db.select().from(canvasPublications).where(eq(canvasPublications.projectId, "project-a"));

  const guest = async () => {
    const link = await makeLink({ deliverableId: w.deliverableId });
    const browser = new Browser();
    expect((await browser.enter(link.token, { name: "Gina", email: "gina@client.test" })).statusCode).toBe(200);
    return { link, browser };
  };
  const live = await guest();
  const revoked = await guest();
  // A guest reads a publication through a link to the canvas, and there alone.
  const [canvas] = await handle.db.select().from(canvases).where(eq(canvases.projectId, "project-a"));
  const board = async () => {
    const link = await makeLink({ scopeType: "canvas", deliverableId: null, projectId: null, canvasId: canvas!.id });
    const browser = new Browser();
    expect((await browser.enter(link.token, { name: "Bo", email: "bo@two.test" })).statusCode).toBe(200);
    // The control: before the move the link shows the publication.
    expect((await browser.view(link.token)).json().canvas).not.toBeNull();
    return { link, browser };
  };
  const liveBoard = await board();
  const revokedBoard = await board();
  await handle.db.update(shareLinks).set({ revokedAt: new Date() }).where(eq(shareLinks.id, revokedBoard.link.id));
  await handle.db.update(shareLinks).set({ revokedAt: new Date() }).where(eq(shareLinks.id, revoked.link.id));

  const admin = await inviteUser({ email: "platform@starship.test", name: "platform", headers: HEADERS });
  await handle.db.update(users).set({ isPlatformAdmin: true }).where(eq(users.id, admin.userId));
  await handle.db.delete(workspaceMembers).where(eq(workspaceMembers.userId, admin.userId));
  const signedIn = await app.inject({ method: "POST", url: "/api/auth/sign-in/email", headers: HEADERS, payload: { email: "platform@starship.test", password: PASSWORD } });
  const cookie = [signedIn.headers["set-cookie"] ?? []].flat().map((entry) => entry.split(";")[0]).join("; ");

  const version = `/videos/versions/${w.versionId}`;
  const notes = `/canvas-publications/${publication!.id}/comments`;
  const member = (who: Who) => ({ request: () => as(who, "GET", version), publication: () => as(who, "GET", notes) });
  const stranger = (headers: Record<string, string>) => ({
    request: () => app.inject({ method: "GET", url: `/api/v1${version}`, headers }),
    publication: () => app.inject({ method: "GET", url: `/api/v1${notes}`, headers }),
  });
  /** A view with no publication in it reads as "not found". */
  const shown = async ({ link, browser }: Awaited<ReturnType<typeof board>>) => {
    const answer = await browser.view(link.token);
    return { statusCode: answer.statusCode === 200 && !answer.json().canvas ? 404 : answer.statusCode, body: answer.body };
  };
  const visitor = (video: Awaited<ReturnType<typeof guest>>, onBoard: Awaited<ReturnType<typeof board>>) => ({
    request: () => video.browser.view(video.link.token),
    publication: () => shown(onBoard),
  });
  Object.assign(readers, {
    owner: member("owner"),
    pm: member("pm"),
    editor: member("editor"),
    writer: member("writer"),
    "client of A": member("client"),
    "client of B": member("client2"),
    "guest, live link": visitor(live, liveBoard),
    "guest, revoked link": visitor(revoked, revokedBoard),
    "platform admin": stranger({ ...HEADERS, cookie }),
    "signed out": stranger(HEADERS),
  });

  expect((await as("pm", "PATCH", at, { clientId: "client-a2" })).statusCode).toBe(200);
  await handle.db.insert(clientProjectAccess).values({ id: generateId(), workspaceId: "a", clientId: "client-a2", memberId: "m-client2", projectId: "project-a" });
  // On show again, as one no move withdrew would be: its company has to answer by itself.
  await handle.db.update(canvasPublications).set({ withdrawnAt: null }).where(eq(canvasPublications.id, publication!.id));
}, 120_000);
afterAll(stopHarness);

/** The request as [status, is its message there]; the publication's notes as a status. */
const EXPECTED: [Reader, [number, boolean], number][] = [
  ["owner", [200, true], 200],
  ["pm", [200, true], 200],
  ["editor", [200, true], 200],
  ["writer", [404, false], 404],
  ["client of A", [404, false], 404],
  ["client of B", [200, false], 404],
  ["guest, live link", [200, false], 404],
  ["guest, revoked link", [404, false], 404],
  ["platform admin", [404, false], 404],
  ["signed out", [404, false], 404],
];

describe("after a move from company A to company B", () => {
  it.each(EXPECTED)("%s", async (reader, request, publication) => {
    const [asked, published] = [await readers[reader].request(), await readers[reader].publication()];
    expect([asked.statusCode, asked.body.includes(MESSAGE), published.statusCode]).toEqual([...request, publication]);
  });
});
