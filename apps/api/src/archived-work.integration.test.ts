/**
 * B6h: archiving takes a video off the table. Nothing is asked of it, by either
 * route, and clients and links no longer find it.
 */
import { randomUUID } from "node:crypto";
import { comments, deliverables, eq, projectContainers, projects, reviewRequests, versions } from "@repo/db/testing";
import { createFakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handle } from "../test/fixtures.js";
import { Browser, makeLink } from "../test/guest-browser.js";
import { inOrder } from "../test/in-order.js";
import { as, category, decide, deliverableRow, ids, json, open, startReviewsHarnessWith, stopHarness, versionRow, world } from "../test/reviews-harness.js";

beforeAll(() => startReviewsHarnessWith(createFakeStorage()), 90_000);
afterAll(stopHarness);

const codeOf = (response: { statusCode: number; body: string }) => [response.statusCode, (JSON.parse(response.body) as { code?: string }).code];
const setArchived = (id: string, isArchived: boolean) => handle.db.update(deliverables).set({ isArchived }).where(eq(deliverables.id, id));
const requestsOf = (versionId: string) => handle.db.select().from(reviewRequests).where(eq(reviewRequests.versionId, versionId));

const STAGES = ["internal", "client"] as const;
type Stage = (typeof STAGES)[number];

/** A cut on which this stage of review can open. */
async function askable(stage: Stage) {
  const w = await world();
  if (stage === "client") {
    await handle.db.update(versions).set({ reviewStatus: "internal_approved" }).where(eq(versions.id, w.versionId));
    await handle.db.update(deliverables).set({ status: "internal_approved" }).where(eq(deliverables.id, w.deliverableId));
  }
  return w;
}
const ask = (stage: Stage, versionId: string, expectedRowVersion = 0) =>
  as("pm", "POST", `/videos/versions/${versionId}/review-requests`, {
    stage, expectedRowVersion, reviewers: [{ userId: stage === "client" ? ids.client : ids.owner }],
  });

describe.each(STAGES)("asking for %s review of archived work", (stage) => {
  it("is refused for an archived video, and changes nothing", async () => {
    const w = await askable(stage);
    const before = [await versionRow(w.versionId), await category(w.taskId)];
    await setArchived(w.deliverableId, true);
    expect(codeOf(await ask(stage, w.versionId))).toEqual([409, "DELIVERABLE_ARCHIVED"]);
    expect([await requestsOf(w.versionId), await versionRow(w.versionId), await category(w.taskId)]).toEqual([[], ...before]);
    // Back on the table, it can be asked for.
    await setArchived(w.deliverableId, false);
    expect((await ask(stage, w.versionId)).statusCode).toBe(201);
  });

  it("is refused in an archived project", async () => {
    const w = await askable(stage);
    const [project] = await handle.db.select().from(projects).where(eq(projects.id, "project-a"));
    await handle.db.update(projects).set({ status: "archived" }).where(eq(projects.id, "project-a"));
    try {
      const refused = await ask(stage, w.versionId);
      expect([...codeOf(refused), json(refused).message]).toEqual([409, "INVALID_TRANSITION", "This project is archived."]);
    } finally {
      await handle.db.update(projects).set({ status: project!.status }).where(eq(projects.id, "project-a"));
    }
    expect(await requestsOf(w.versionId)).toEqual([]);
  });

  it.each([["the request", true], ["the archive", false]])("a request and the archive of its video, %s first", async (_who, askFirst) => {
    const w = await askable(stage);
    const { rowVersion } = await deliverableRow(w.deliverableId);
    const go = () => ask(stage, w.versionId);
    const archive = () => as("pm", "POST", `/videos/assets/${w.deliverableId}/archive`, { expectedRowVersion: rowVersion });
    const held = { table: "deliverables", id: w.deliverableId } as const;
    if (askFirst) {
      const [asked, archived] = await inOrder(held, go, archive);
      expect([asked.statusCode, codeOf(archived)]).toEqual([201, [409, "STALE_RESOURCE"]]);
    } else {
      const [archived, asked] = await inOrder(held, archive, go);
      expect([archived.statusCode, codeOf(asked)]).toEqual([200, [409, "DELIVERABLE_ARCHIVED"]]);
      expect(await requestsOf(w.versionId)).toEqual([]);
    }
  });

  it.each([["the request", true], ["the archive", false]])("a request and the archive of its project, %s first", async (_who, askFirst) => {
    const w = await askable(stage);
    const [project] = await handle.db.select().from(projects).where(eq(projects.id, "project-a"));
    const go = () => ask(stage, w.versionId);
    const archive = () => as("pm", "PATCH", "/projects/project-a", { status: "archived" });
    const held = { table: "projects", id: "project-a" } as const;
    try {
      const [asked, archived] = askFirst ? await inOrder(held, go, archive) : (await inOrder(held, archive, go)).reverse();
      expect([asked!.statusCode, archived!.statusCode], asked!.body + archived!.body).toEqual([askFirst ? 201 : 409, 200]);
      expect(await requestsOf(w.versionId)).toHaveLength(askFirst ? 1 : 0);
    } finally {
      await handle.db.update(projects).set({ status: project!.status }).where(eq(projects.id, "project-a"));
    }
  });
});

/** A cut the client is asked about, which they may play, comment on and download. */
async function shared() {
  const w = await askable("client");
  const key = `workspaces/a/uploads/${w.versionId}/original`;
  await handle.db.update(versions).set({ originalKey: key, clientDownloadEnabled: true }).where(eq(versions.id, w.versionId));
  const requestId = await open(w, "pm", { stage: "client", reviewers: [{ userId: ids.client }] });
  await handle.db.insert(comments).values({
    id: randomUUID(), workspaceId: "a", versionId: w.versionId, authorUserId: ids.client, body: { type: "doc", content: [] }, plainText: `Brighter ${w.versionId}`, audience: "client",
  });
  return { ...w, requestId };
}
type Shared = Awaited<ReturnType<typeof shared>>;

describe("archived work, outside the studio", () => {
  const VERSION: [string, (w: Shared) => Parameters<typeof as>][] = [
    ["the version", (w) => ["client", "GET", `/videos/versions/${w.versionId}`]],
    ["its comments", (w) => ["client", "GET", `/videos/versions/${w.versionId}/comments`]],
    ["a new comment", (w) => ["client", "POST", `/videos/versions/${w.versionId}/comments`, { body: "Hello", frame: 0 }]],
    ["its playlist", (w) => ["client", "GET", `/videos/versions/${w.versionId}/hls/master.m3u8`]],
    ["the original", (w) => ["client", "GET", `/videos/versions/${w.versionId}/download`]],
  ];

  it("a client no longer finds it, in no list and at no address, until it is back", async () => {
    const w = await shared();
    const lists = ["/portal", "/projects/project-a/videos", "/projects/project-a/videos?archived=true", "/search?q=Hero", "/projects/project-a/folders/download"];
    const found = async () => Promise.all(lists.map(async (url) => (await as("client", "GET", url)).body.includes(w.deliverableId)));
    expect(await found()).toEqual([true, true, false, true, true]);
    for (const [name, call] of VERSION.slice(0, 2)) expect((await as(...call(w))).statusCode, name).toBe(200);

    await setArchived(w.deliverableId, true);
    expect(await found()).toEqual([false, false, false, false, false]);
    for (const [name, call] of VERSION) {
      const answer = await as(...call(w));
      expect([answer.statusCode, json(answer).reason], `${name}: ${answer.body}`).toEqual([404, "visibility"]);
    }
    const decided = await decide("client", w.requestId);
    expect([decided.statusCode, json(decided).reason]).toEqual([404, "visibility"]);
    expect((await requestsOf(w.versionId))[0]!.status).toBe("open");
    // The studio still sees it.
    expect((await as("pm", "GET", `/videos/versions/${w.versionId}`)).statusCode).toBe(200);

    await setArchived(w.deliverableId, false);
    expect(await found()).toEqual([true, true, false, true, true]);
  });

  it("its folder counts count nothing archived", async () => {
    const before = json(await as("client", "GET", "/projects/project-a/videos")).folderCounts;
    const w = await shared();
    expect(json(await as("client", "GET", "/projects/project-a/videos")).folderCounts).toEqual({ ...before, all: before.all + 1, unfiled: before.unfiled + 1 });
    await setArchived(w.deliverableId, true);
    expect(json(await as("client", "GET", "/projects/project-a/videos")).folderCounts).toEqual({ ...before, archived: 0 });
  });

  it("a folder tree does not lead to a project with archived work alone", async () => {
    const [container, project] = [randomUUID(), randomUUID()];
    await handle.db.insert(projectContainers).values({ id: container, workspaceId: "a", clientId: "client-a", depth: 1, name: "Spring" });
    await handle.db.insert(projects).values({ id: project, workspaceId: "a", clientId: "client-a", containerId: container, name: "Spring film" });
    const granted = await as("pm", "PUT", `/projects/${project}/client-access`, { memberId: "m-client", granted: true });
    expect(granted.statusCode, granted.body).toBe(200);
    const w = await world();
    await handle.db.update(deliverables).set({ projectId: project, taskId: null }).where(eq(deliverables.id, w.deliverableId));
    const tree = async () => (await as("client", "GET", "/portal/hierarchy")).body;
    expect(await tree()).toContain(container);
    await setArchived(w.deliverableId, true);
    const hidden = await tree();
    expect([hidden.includes(container), hidden.includes(project)]).toEqual([false, false]);
  });

  it.each(["deliverable", "project"] as const)("a guest with a %s link neither", async (scopeType) => {
    const w = await shared();
    const link = await makeLink({
      scopeType, deliverableId: scopeType === "deliverable" ? w.deliverableId : null, projectId: "project-a", canApprove: true, canDownload: true,
    });
    const guest = new Browser();
    await guest.enter(link.token, { name: "Gina", email: "gina@client.test" });
    expect((await guest.view(link.token)).body).toContain(w.versionId);
    const at = `/api/v1/share/${link.token}/versions/${w.versionId}`;
    expect((await guest.send("GET", `${at}/download`)).statusCode).toBe(200);

    await setArchived(w.deliverableId, true);
    const view = await guest.view(link.token);
    expect([view.statusCode, view.body.includes(w.deliverableId), view.body.includes(`Brighter ${w.versionId}`)]).toEqual([200, false, false]);
    const answers = [
      await guest.send("GET", `${at}/download`),
      await guest.comment(link.token, w.versionId),
      await guest.send("GET", `/api/v1/share/${link.token}/hls/${w.versionId}/master.m3u8`),
      await guest.send("POST", `/api/v1/share/${link.token}/review-requests/${w.requestId}/decisions`, { decision: "approve" }, { "idempotency-key": randomUUID() }),
    ];
    expect(answers.map((answer) => [answer.statusCode, json(answer).reason])).toEqual(answers.map(() => [404, "visibility"]));
  });

  it("a link to nothing but archived work is refused", async () => {
    const w = await shared();
    await setArchived(w.deliverableId, true);
    const make = () => as("pm", "POST", "/share-links", { scope: "video", assetId: w.deliverableId }, null);
    expect(codeOf(await make())).toEqual([422, "EMPTY_SCOPE"]);
    await setArchived(w.deliverableId, false);
    expect((await make()).statusCode).toBe(201);
  });
});
