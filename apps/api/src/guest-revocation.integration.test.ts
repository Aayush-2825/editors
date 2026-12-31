/**
 * A revoked link stops every guest route, and stays stopped for a request that was
 * already let in: what a guest writes reads its link again under lock (MASTER §5).
 */
import { randomUUID } from "node:crypto";
import { waitForLockWaits, comments, eq, shareLinks, storyboardExports, storyboardVersions } from "@repo/db/testing";
import { createStorageClient } from "@repo/storage";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handle, routes } from "../test/fixtures.js";
import { Browser, makeLink } from "../test/guest-browser.js";
import { inOrder } from "../test/in-order.js";
import { as, json, startReviewsHarnessWith, stopHarness, world } from "../test/reviews-harness.js";
import { scriptWorld } from "../test/script-reviews.js";

/** Signs without calling anywhere: the addresses are read, never fetched. */
const storage = createStorageClient({ endpoint: "http://127.0.0.1:9", region: "auto", bucket: "b", accessKeyId: "k", secretAccessKey: "s" });

beforeAll(async () => startReviewsHarnessWith(storage), 90_000);
afterAll(stopHarness);

const SHARE = "/api/v1/share/:token";
const GINA = { name: "Gina", email: "gina@client.test" };
type Answer = { statusCode: number; json: () => unknown; body: string };
const outcome = (answer: Answer) => [answer.statusCode, (answer.json() as { code?: string }).code];
const ok = (answer: Answer, status = 200) => {
  expect(answer.statusCode, answer.body).toBe(status);
  return json(answer);
};

async function board() {
  const boardId = ok(await as("pm", "POST", "/projects/project-a/storyboards", { title: "Cold open" }), 201).storyboard.id as string;
  ok(await as("pm", "POST", `/storyboards/${boardId}/frames`, { caption: "a" }), 201);
  const versionId = ok(await as("editor", "POST", `/storyboards/${boardId}/versions`, { label: "One" }), 201).version.id as string;
  for (const [path, set] of [["visibility", { isClientVisible: true }], ["download-access", { clientDownloadEnabled: true }]] as const) {
    const [row] = await handle.db.select().from(storyboardVersions).where(eq(storyboardVersions.id, versionId));
    ok(await as("pm", "PATCH", `/storyboard-versions/${versionId}/${path}`, { ...set, expectedRowVersion: row!.rowVersion }));
  }
  return { boardId, versionId };
}

async function entered(token: string) {
  const browser = new Browser();
  ok(await browser.enter(token, GINA));
  return browser;
}

/** Revoked and nothing else: the sessions and the status stay, so only the link's check can refuse. */
const revokeQuietly = (id: string) => handle.db.update(shareLinks).set({ revokedAt: new Date() }).where(eq(shareLinks.id, id));

/** One request for each guest route, by its pattern. A new route fails the suite until it is here. */
const REQUESTS: Record<string, { url: string; payload?: object }> = {
  [`GET ${SHARE}`]: { url: "" },
  [`POST ${SHARE}/guest`]: { url: "/guest", payload: GINA },
  [`POST ${SHARE}/verification`]: { url: "/verification", payload: {} },
  [`POST ${SHARE}/verification/confirm`]: { url: "/verification/confirm", payload: { code: "000000" } },
  [`GET ${SHARE}/hls/:versionId/master.m3u8`]: { url: "/hls/version-a/master.m3u8" },
  [`GET ${SHARE}/hls/:versionId/:variantName`]: { url: "/hls/version-a/720p.m3u8" },
  [`POST ${SHARE}/versions/:versionId/comments`]: { url: "/versions/version-a/comments", payload: { body: "note", frame: 0 } },
  [`POST ${SHARE}/script-versions/:versionId/comments`]: { url: "/script-versions/script-version-a/comments", payload: { body: "note" } },
  [`POST ${SHARE}/storyboard-versions/:versionId/comments`]: { url: `/storyboard-versions/${randomUUID()}/comments`, payload: { body: "note" } },
  [`POST ${SHARE}/storyboard-versions/:versionId/exports`]: { url: `/storyboard-versions/${randomUUID()}/exports`, payload: { layout: 4 } },
  [`GET ${SHARE}/storyboard-exports/:exportId`]: { url: `/storyboard-exports/${randomUUID()}` },
  [`POST ${SHARE}/review-requests/:requestId/decisions`]: { url: "/review-requests/request-a/decisions", payload: { decision: "approve" } },
  [`GET ${SHARE}/versions/:versionId/download`]: { url: "/versions/version-a/download" },
};

const guestRoutes = () => [...new Set(routes.filter((r) => r.url.startsWith("/api/v1/share/") && r.method !== "HEAD").map((r) => `${r.method} ${r.url}`))].sort();

describe("every guest route", () => {
  it("is listed here", () => {
    expect(guestRoutes()).toEqual(Object.keys(REQUESTS).sort());
  });

  it("refuses a revoked link, to a guest who was already in", async () => {
    const link = await makeLink();
    const browser = await entered(link.token);
    const send = (route: string) => {
      const { url, payload } = REQUESTS[route]!;
      const method = route.split(" ")[0] as "GET" | "POST";
      return browser.send(method, `/api/v1/share/${link.token}${url}`, payload, method === "POST" ? { "idempotency-key": randomUUID() } : {});
    };
    // A control: while the link is open no route gives this answer.
    for (const route of guestRoutes().filter((r) => r !== `POST ${SHARE}/guest`)) {
      expect(outcome(await send(route))[1], route).not.toBe("SHARE_LINK_NOT_FOUND");
    }
    await revokeQuietly(link.id);
    const answers: Record<string, unknown> = {};
    for (const route of guestRoutes()) answers[route] = outcome(await send(route));
    expect(answers).toEqual(Object.fromEntries(guestRoutes().map((route) => [route, [404, "SHARE_LINK_NOT_FOUND"]])));
  });
});

/** `act` runs while `request` has passed the route's check and waits for the project. */
async function between<T>(request: () => PromiseLike<T>, act: () => PromiseLike<unknown>): Promise<T> {
  const client = await handle.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT id FROM projects WHERE id = 'project-a' FOR NO KEY UPDATE");
    const pending = Promise.resolve(request());
    await waitForLockWaits(handle.pool, 1);
    await act();
    await client.query("COMMIT");
    return await pending;
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
}

const SUBJECTS = {
  video: async () => {
    const w = await world();
    const link = await makeLink({ deliverableId: w.deliverableId });
    return { link, path: `versions/${w.versionId}/comments`, body: { body: "Trim it", frame: 0 }, versionId: w.versionId };
  },
  script: async () => {
    const w = await scriptWorld({}, { isClientVisible: true });
    const link = await makeLink({ scopeType: "script", deliverableId: null, scriptId: w.scriptId });
    return { link, path: `script-versions/${w.versionId}/comments`, body: { body: "Trim it" }, versionId: w.versionId };
  },
  storyboard: async () => {
    const b = await board();
    const link = await makeLink({ scopeType: "storyboard", deliverableId: null, storyboardId: b.boardId });
    return { link, path: `storyboard-versions/${b.versionId}/comments`, body: { body: "Trim it" }, versionId: b.versionId };
  },
};

const revoke = async (id: string) => ok(await as("pm", "DELETE", `/share-links/${id}`, { expectedRowVersion: 0 }));

describe.each(Object.entries(SUBJECTS))("a guest's note on a %s", (_name, setUp) => {
  it.each([
    ["the link is revoked", revoke, [404, "SHARE_LINK_NOT_FOUND"]],
    ["notes are switched off", async (id: string) => ok(await as("pm", "PATCH", `/share-links/${id}`, { expectedRowVersion: 0, canComment: false })), [403, "FORBIDDEN"]],
  ] as const)("is not written when %s after the route let it in", async (_what, change, refusal) => {
    const s = await setUp();
    const browser = await entered(s.link.token);
    const before = (await handle.db.select().from(comments)).length;
    const answer = await between(
      () => browser.send("POST", `/api/v1/share/${s.link.token}/${s.path}`, s.body),
      () => change(s.link.id),
    );
    expect(outcome(answer), answer.body).toEqual(refusal);
    expect((await handle.db.select().from(comments)).length).toBe(before);
  });
});

it("a note that holds the link first is written, and the revoke waits for it", async () => {
  const s = await SUBJECTS.video();
  const browser = await entered(s.link.token);
  const url = `/api/v1/share/${s.link.token}/${s.path}`;
  const parentId = ok(await browser.send("POST", url, s.body), 201).comment.id as string;
  const [note, revoked] = await inOrder(
    { table: "versions", id: s.versionId! },
    () => browser.send("POST", url, { ...s.body, parentId }),
    () => as("pm", "DELETE", `/share-links/${s.link.id}`, { expectedRowVersion: 0 }),
  );
  expect([note.statusCode, revoked.statusCode]).toEqual([201, 200]);
});

describe("a guest's PDF and a revoke", () => {
  async function setUp() {
    const b = await board();
    const link = await makeLink({ scopeType: "storyboard", deliverableId: null, storyboardId: b.boardId, canDownload: true });
    const browser = await entered(link.token);
    const ask = () => browser.send("POST", `/api/v1/share/${link.token}/storyboard-versions/${b.versionId}/exports`, { layout: 4 });
    const asked = () => handle.db.select().from(storyboardExports).where(eq(storyboardExports.storyboardId, b.boardId));
    return { ...b, link, browser, ask, asked };
  }

  it.each([true, false])("revoke first: %s", async (revokeFirst) => {
    const s = await setUp();
    const held = { table: "share_links", id: s.link.id } as const;
    const revoking = () => as("pm", "DELETE", `/share-links/${s.link.id}`, { expectedRowVersion: 0 });
    const [revoked, made] = revokeFirst ? await inOrder(held, revoking, s.ask) : (await inOrder(held, s.ask, revoking)).reverse() as never;
    expect((revoked as Answer).statusCode).toBe(200);
    expect(outcome(made as Answer)).toEqual(revokeFirst ? [404, "SHARE_LINK_NOT_FOUND"] : [202, undefined]);
    expect(await s.asked()).toHaveLength(revokeFirst ? 0 : 1);
  });

  it("gives the guest an address that lives five minutes, as their other downloads do", async () => {
    const s = await setUp();
    const exportId = ok(await s.ask(), 202).export.id as string;
    await handle.db.update(storyboardExports).set({ status: "ready", objectKey: `workspaces/a/derived/exports/${exportId}.pdf` }).where(eq(storyboardExports.id, exportId));
    const read = ok(await s.browser.send("GET", `/api/v1/share/${s.link.token}/storyboard-exports/${exportId}`));
    expect(new URL(read.export.url as string).searchParams.get("X-Amz-Expires")).toBe("300");
  });
});
