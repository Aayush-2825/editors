/** Frame links, published versions of a board, the notes on both, and their review (STORYBOARDS-PLAN §2–§5). */
import { randomUUID } from "node:crypto";
import {
  asc,
  deliverables,
  editorLedgerEntries,
  eq,
  projects,
  workflowStatuses,
  reviewRequestReviewers,
  reviewRequests,
  scripts,
  shareLinks,
  storyboardExports,
  storyboardFrames,
  storyboards,
  storyboardVersionFrames,
  storyboardVersions,
  tasks,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inboxOf, runInbox } from "../test/consume.js";
import { app, guestCodes, handle } from "../test/fixtures.js";
import { Browser } from "../test/guest-browser.js";
import { inOrder } from "../test/in-order.js";
import { queriesOf } from "../test/queries.js";
import { as, decide, decisionsOf, HEADERS, ids, json, requestRow, startReviewsHarness, stopHarness, world, type Who } from "../test/reviews-harness.js";

beforeAll(startReviewsHarness, 60_000);
afterAll(stopHarness);

const ORDERS = [true, false] as const;
type Answer = { statusCode: number; json: () => unknown; body: string };
const ok = (answer: Answer, status = 200) => {
  expect(answer.statusCode, answer.body).toBe(status);
  return json(answer as never);
};
const outcome = (answer: Answer) => [answer.statusCode, (answer.json() as { code?: string }).code];

async function board(captions: string[] = ["a"]) {
  const boardId = ok(await as("pm", "POST", "/projects/project-a/storyboards", { title: "Cold open" }), 201).storyboard.id as string;
  const frames: string[] = [];
  for (const caption of captions) frames.push(ok(await as("pm", "POST", `/storyboards/${boardId}/frames`, { caption, notes: "team only" }), 201).frame.id);
  return { boardId, frames };
}
const publish = (boardId: string, label: string, who: Who = "editor") => as(who, "POST", `/storyboards/${boardId}/versions`, { label });
const published = async (boardId: string, label = "One") => ok(await publish(boardId, label), 201).version.id as string;
const boardRow = async (id: string) => (await handle.db.select().from(storyboards).where(eq(storyboards.id, id)))[0]!;
const versionRow = async (id: string) => (await handle.db.select().from(storyboardVersions).where(eq(storyboardVersions.id, id)))[0]!;
const frameRow = async (id: string) => (await handle.db.select().from(storyboardFrames).where(eq(storyboardFrames.id, id)))[0]!;
const statusesOf = async (boardId: string) =>
  (
    await handle.db.select().from(storyboardVersions).where(eq(storyboardVersions.storyboardId, boardId)).orderBy(asc(storyboardVersions.versionNumber))
  ).map((row) => [row.versionNumber, row.reviewStatus]);
type Ask = { stage?: "internal" | "client"; reviewers: object[]; makeClientVisible?: boolean; isFinal?: boolean };
const ask = async (versionId: string, body: Ask, who: Who = "pm") =>
  as(who, "POST", `/storyboard-versions/${versionId}/review-requests`, { stage: "internal", expectedRowVersion: (await versionRow(versionId)).rowVersion, ...body });
const openOn = async (versionId: string, body: Ask) => ok(await ask(versionId, body), 201).reviewRequest.id as string;

describe("frame links", () => {
  const links = (b: { boardId: string; frames: string[] }, set: object, expectedRowVersion = 0, who: Who = "pm") =>
    as(who, "PUT", `/storyboards/${b.boardId}/frames/${b.frames[0]}/links`, { script: null, taskId: null, deliverableId: null, expectedRowVersion, ...set });

  it("holds a script's shot, a task and a video of the project by id, and lets them go", async () => {
    const b = await board();
    const video = await world();
    const scriptId = randomUUID();
    await handle.db.insert(scripts).values({ id: scriptId, workspaceId: "a", projectId: "project-a", title: "S", createdByUserId: ids.writer });
    const [task] = await handle.db.select().from(tasks).limit(1);
    const set = { script: { id: scriptId, blockId: "block-1" }, taskId: task!.id, deliverableId: video.deliverableId };
    const { frame } = ok(await links(b, set));
    expect(frame).toMatchObject({ scriptId, scriptBlockId: "block-1", taskId: task!.id, deliverableId: video.deliverableId, rowVersion: 1 });
    expect(outcome(await links(b, set))).toEqual([409, "STALE_RESOURCE"]);
    expect(ok(await links(b, {}, 1)).frame).toMatchObject({ scriptId: null, scriptBlockId: null, taskId: null, deliverableId: null });
  });

  it("answers 404 for a target that is not there, or is of another project", async () => {
    const b = await board();
    const video = await world();
    const elsewhere = ok(await as("pm", "POST", "/projects/project-a/storyboards", { title: "x" }), 201).storyboard.id as string;
    expect(elsewhere).toBeTruthy();
    for (const [set, code] of [
      [{ script: { id: randomUUID(), blockId: "b" } }, "SCRIPT_NOT_FOUND"],
      [{ taskId: randomUUID() }, "TASK_NOT_FOUND"],
      [{ deliverableId: randomUUID() }, "DELIVERABLE_NOT_FOUND"],
    ] as const) {
      expect(outcome(await links(b, set)), code).toEqual([404, code]);
    }
    expect((await links(b, { deliverableId: video.deliverableId }, 0, "writer")).statusCode).toBe(404);
    expect((await frameRow(b.frames[0]!)).rowVersion).toBe(0);
  });

  it("takes nothing of another project, whoever sees both", async () => {
    const b = await board();
    const projectId = `p-${randomUUID()}`;
    await handle.db.insert(projects).values({ id: projectId, workspaceId: "a", name: "Other", clientId: "client-a" });
    const [deliverableId, taskId, scriptId] = [randomUUID(), randomUUID(), randomUUID()];
    await handle.db.insert(deliverables).values({ id: deliverableId, workspaceId: "a", projectId, name: "Cut" });
    const [status] = await handle.db.select().from(workflowStatuses).limit(1);
    await handle.db.insert(tasks).values({ id: taskId, workspaceId: "a", projectId, statusId: status!.id, title: "T", position: "a0" });
    await handle.db.insert(scripts).values({ id: scriptId, workspaceId: "a", projectId, title: "S", createdByUserId: ids.writer });
    expect(outcome(await links(b, { deliverableId }))).toEqual([404, "DELIVERABLE_NOT_FOUND"]);
    expect(outcome(await links(b, { taskId }))).toEqual([404, "TASK_NOT_FOUND"]);
    expect(outcome(await links(b, { script: { id: scriptId, blockId: "b" } }))).toEqual([404, "SCRIPT_NOT_FOUND"]);
  });

  it("makes one task from a frame, however often it is asked", async () => {
    const b = await board(["Door opens"]);
    const make = () => as("pm", "POST", `/storyboards/${b.boardId}/frames/${b.frames[0]}/task`, { expectedRowVersion: 0 });
    const first = ok(await make(), 201);
    const again = ok(await make(), 200);
    expect([again.taskId, first.frame.taskId]).toEqual([first.taskId, first.taskId]);
    const [task] = await handle.db.select().from(tasks).where(eq(tasks.id, first.taskId));
    expect(task).toMatchObject({ title: "Door opens", projectId: "project-a" });
    // Whoever is not on the project finds no board to make one from.
    const other = await board();
    expect((await as("writer", "POST", `/storyboards/${other.boardId}/frames/${other.frames[0]}/task`, { expectedRowVersion: 0 })).statusCode).toBe(404);
  });
});

describe("publishing", () => {
  it("keeps the frames as they were, without the notes, hidden, and in place of the older one", async () => {
    const empty = await board([]);
    expect(outcome(await publish(empty.boardId, "One"))).toEqual([422, "STORYBOARD_EMPTY"]);
    expect(await statusesOf(empty.boardId)).toEqual([]);

    const b = await board(["a", "b"]);
    const one = await published(b.boardId);
    ok(await as("pm", "PATCH", `/storyboards/${b.boardId}/frames/${b.frames[0]}`, { caption: "changed", expectedRowVersion: 0 }));
    const read = ok(await as("pm", "GET", `/storyboard-versions/${one}`));
    expect(read.version).toMatchObject({ versionNumber: 1, label: "One", isClientVisible: false, reviewStatus: "draft", openRequest: null });
    expect(read.frames.map((frame: { caption: string }) => frame.caption)).toEqual(["a", "b"]);
    expect(JSON.stringify(read)).not.toContain("team only");
    expect((await handle.db.select().from(storyboardVersionFrames).where(eq(storyboardVersionFrames.storyboardVersionId, one))).length).toBe(2);
    expect((await boardRow(b.boardId)).currentVersionId).toBe(one);

    ok(await publish(b.boardId, "Two"), 201);
    expect(await statusesOf(b.boardId)).toEqual([[1, "superseded"], [2, "draft"]]);
    const listed = ok(await as("pm", "GET", `/storyboards/${b.boardId}/versions`)).versions;
    expect(listed.map((version: { versionNumber: number }) => version.versionNumber)).toEqual([2, 1]);
    expect((await as("client", "GET", `/storyboard-versions/${one}`)).statusCode).toBe(403);
    expect((await as("writer", "GET", `/storyboard-versions/${one}`)).statusCode).toBe(404);
  });

  it("is shown to the client, and its download allowed, by a manager on the copy they saw", async () => {
    const b = await board();
    const versionId = await published(b.boardId);
    const flip = (who: Who, path: string, body: object) => as(who, "PATCH", `/storyboard-versions/${versionId}/${path}`, body);
    expect((await flip("editor", "visibility", { isClientVisible: true, expectedRowVersion: 0 })).statusCode).toBe(403);
    expect(ok(await flip("pm", "visibility", { isClientVisible: true, expectedRowVersion: 0 })).version).toMatchObject({ isClientVisible: true, rowVersion: 1 });
    expect(outcome(await flip("pm", "visibility", { isClientVisible: false, expectedRowVersion: 0 }))).toEqual([409, "STALE_RESOURCE"]);
    expect(ok(await flip("pm", "download-access", { clientDownloadEnabled: true, expectedRowVersion: 1 })).version.clientDownloadEnabled).toBe(true);
    // A new version starts hidden.
    expect((await versionRow(await published(b.boardId, "Two"))).isClientVisible).toBe(false);
  });
});

describe("notes on a board", () => {
  it("are the team's on the live draft, and stay apart from a version's", async () => {
    const b = await board();
    const draft = (body: object) => as("editor", "POST", `/storyboards/${b.boardId}/comments`, body);
    const first = ok(await draft({ body: "on the draft", frameId: b.frames[0] }), 201).comment;
    expect(first).toMatchObject({ visibility: "internal", frameId: b.frames[0] });
    expect(outcome(await draft({ body: "to the client", visibility: "client" }))).toEqual([422, "CLIENT_COMMENT_NEEDS_VERSION"]);
    expect(outcome(await draft({ body: "x", frameId: randomUUID() }))).toEqual([404, "FRAME_NOT_FOUND"]);

    const versionId = await published(b.boardId);
    const onVersion = (who: Who, body: object) => as(who, "POST", `/storyboard-versions/${versionId}/comments`, body);
    expect(ok(await onVersion("pm", { body: "for the client", visibility: "client", frameId: b.frames[0] }), 201).comment.visibility).toBe("client");
    // An editor does not choose the audience.
    expect(ok(await onVersion("editor", { body: "team", visibility: "client" }), 201).comment.visibility).toBe("internal");
    expect(outcome(await onVersion("pm", { body: "reply", parentId: first.id }))).toEqual([404, "COMMENT_NOT_FOUND"]);
    const bodies = async (url: string) => ok(await as("pm", "GET", url)).comments.map((comment: { body: string }) => comment.body);
    expect(await bodies(`/storyboards/${b.boardId}/comments`)).toEqual(["on the draft"]);
    expect(await bodies(`/storyboard-versions/${versionId}/comments`)).toEqual(["for the client", "team"]);
    // A frame added after the version is none of its frames.
    const later = ok(await as("pm", "POST", `/storyboards/${b.boardId}/frames`, {}), 201).frame.id as string;
    expect(outcome(await onVersion("pm", { body: "x", frameId: later }))).toEqual([404, "FRAME_NOT_FOUND"]);
  });
});

describe("what the database itself refuses of a version", () => {
  it.each([
    ["a blank label", { label: "   " }, "storyboard_versions_label_check"],
    ["a blank title", { title: " " }, "storyboard_versions_title_check"],
    ["a shape that does not exist", { aspectRatio: "2:1" as never }, "storyboard_versions_aspect_ratio_check"],
  ])("refuses %s", async (_name, set, constraint) => {
    const versionId = await published((await board()).boardId);
    await expect(handle.db.update(storyboardVersions).set(set).where(eq(storyboardVersions.id, versionId))).rejects.toMatchObject({ cause: { constraint } });
  });
});

describe("review of a version", () => {
  it("is asked of a manager, decided, and mirrored on the board", async () => {
    const b = await board();
    const versionId = await published(b.boardId);
    const candidates = ok(await as("pm", "GET", `/storyboard-versions/${versionId}/reviewer-candidates?stage=internal`)).candidates;
    expect(JSON.stringify(candidates)).toContain(ids.pm2);
    const requestId = await openOn(versionId, { isFinal: true, reviewers: [{ userId: ids.pm2 }] });
    expect((await boardRow(b.boardId)).status).toBe("in_review");
    const inbox = ok(await as("pm2", "GET", "/inbox?tab=needs_review")).items;
    expect(inbox.map((item: { id: string }) => item.id)).toContain(requestId);
    const view = ok(await as("pm", "GET", `/storyboard-versions/${versionId}`)).version.openRequest;
    expect(view.subject).toEqual({ kind: "storyboard_version", id: versionId, containerId: b.boardId, title: "Cold open" });
    await runInbox(handle, [requestId]);
    const told = (await inboxOf(handle, ids.pm2)).find((row) => row.targetId === requestId);
    expect(told).toMatchObject({ body: "pm asked you to review the storyboard Cold open v1.", linkUrl: `/storyboards/${b.boardId}?version=${versionId}` });
    ok(await decide("pm2", requestId), 201);
    expect((await requestRow(requestId)).status).toBe("approved");
    expect([(await versionRow(versionId)).reviewStatus, (await boardRow(b.boardId)).status]).toEqual(["approved", "approved"]);
  });

  it("is never its publisher's to decide", async () => {
    const b = await board();
    const versionId = ok(await publish(b.boardId, "Mine", "pm"), 201).version.id as string;
    expect((await ask(versionId, { reviewers: [{ userId: ids.pm }] }, "pm2")).statusCode).toBe(422);
  });

  it("asks the client only about a version they may see, which then cannot be hidden", async () => {
    const b = await board();
    const versionId = await published(b.boardId);
    const body: Ask = { stage: "client", reviewers: [{ userId: ids.client }] };
    expect(outcome(await ask(versionId, body))).toEqual([422, "CLIENT_VISIBILITY_REQUIRED"]);
    await openOn(versionId, { ...body, makeClientVisible: true });
    const { isClientVisible, rowVersion } = await versionRow(versionId);
    expect(isClientVisible).toBe(true);
    const hidden = await as("pm", "PATCH", `/storyboard-versions/${versionId}/visibility`, { isClientVisible: false, expectedRowVersion: rowVersion });
    expect(hidden.statusCode).toBe(409);
  });

  it("marks a seat ineligible when its holder loses the project", async () => {
    const b = await board();
    const versionId = await published(b.boardId);
    const requestId = await openOn(versionId, { stage: "client", makeClientVisible: true, reviewers: [{ userId: ids.client }] });
    const grant = async (projectIds: string[]) => ok(await as("owner", "PUT", "/members/m-client/client-access", { projectIds }));
    await grant([]);
    const seats = await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, requestId));
    expect(seats.map((seat) => seat.state)).toEqual(["ineligible"]);
    expect((await requestRow(requestId)).status).toBe("open");
    await grant(["project-a"]);
  });
});

/** Each pair is started with the board's row held, so the order is chosen and not hoped for. */
describe("races on one board", () => {
  const BOARD = (id: string) => ({ table: "storyboards", id }) as const;

  it("two publishes: two numbers, and only the last is not replaced", async () => {
    const b = await board();
    const [a, c] = await inOrder(BOARD(b.boardId), () => publish(b.boardId, "One"), () => publish(b.boardId, "Two"));
    expect([a, c].map((answer) => [answer.statusCode, json(answer).version.versionNumber])).toEqual([[201, 1], [201, 2]]);
    expect(await statusesOf(b.boardId)).toEqual([[1, "superseded"], [2, "draft"]]);
  });

  it.each(ORDERS)("publish × decide, decide first: %s", async (decideFirst) => {
    const b = await board();
    const versionId = await published(b.boardId);
    const requestId = await openOn(versionId, { isFinal: true, reviewers: [{ userId: ids.pm2 }] });
    const deciding = () => decide("pm2", requestId);
    const publishing = () => publish(b.boardId, "Two");
    if (decideFirst) {
      const [decided, second] = await inOrder(BOARD(b.boardId), deciding, publishing);
      expect([decided.statusCode, second.statusCode]).toEqual([201, 201]);
      expect((await requestRow(requestId)).status).toBe("approved");
      expect(await statusesOf(b.boardId)).toEqual([[1, "approved"], [2, "draft"]]);
    } else {
      const [second, decided] = await inOrder(BOARD(b.boardId), publishing, deciding);
      expect([second.statusCode, outcome(decided)]).toEqual([201, [409, "REQUEST_CLOSED"]]);
      expect((await requestRow(requestId)).status).toBe("superseded");
      expect(await decisionsOf(requestId)).toEqual([]);
    }
    expect((await boardRow(b.boardId)).status).toBe("draft");
  });

  it.each(ORDERS)("publish × a frame's edit, publish first: %s", async (publishFirst) => {
    const b = await board(["before"]);
    const publishing = () => publish(b.boardId, "One");
    const editing = () => as("pm", "PATCH", `/storyboards/${b.boardId}/frames/${b.frames[0]}`, { caption: "after", expectedRowVersion: 0 });
    const [x, y] = publishFirst ? await inOrder(BOARD(b.boardId), publishing, editing) : (await inOrder(BOARD(b.boardId), editing, publishing)).reverse();
    expect([x!.statusCode, y!.statusCode]).toEqual([201, 200]);
    const [kept] = await handle.db.select().from(storyboardVersionFrames).where(eq(storyboardVersionFrames.storyboardVersionId, json(x!).version.id));
    expect(kept!.caption).toBe(publishFirst ? "before" : "after");
  });

  it("two requests on one version: one opens", async () => {
    const b = await board();
    const versionId = await published(b.boardId);
    const asking = () => ask(versionId, { reviewers: [{ userId: ids.pm2 }] });
    const [a, c] = await inOrder(BOARD(b.boardId), asking, asking);
    expect([a.statusCode, c.statusCode]).toEqual([201, 409]);
    expect(await handle.db.select().from(reviewRequests).where(eq(reviewRequests.storyboardId, b.boardId))).toHaveLength(1);
  });
});

describe("what a client and a guest are shown", () => {
  const SECRET = "team only";
  async function shown() {
    const b = await board(["first", "second"]);
    const versionId = await published(b.boardId);
    ok(await as("pm", "POST", `/storyboard-versions/${versionId}/comments`, { body: "team talk" }), 201);
    ok(await as("pm", "POST", `/storyboard-versions/${versionId}/comments`, { body: "for you", visibility: "client", frameId: b.frames[0] }), 201);
    ok(await as("pm", "POST", `/storyboards/${b.boardId}/comments`, { body: "draft talk" }), 201);
    return { ...b, versionId };
  }
  const show = async (versionId: string, isClientVisible = true) =>
    ok(await as("pm", "PATCH", `/storyboard-versions/${versionId}/visibility`, { isClientVisible, expectedRowVersion: (await versionRow(versionId)).rowVersion }));
  const listed = async () => ok(await as("client", "GET", "/portal/storyboards")).storyboards.map((row: { id: string }) => row.id);

  it("only a version shown to them, its frames and the notes written to them", async () => {
    const b = await shown();
    const read = () => as("client", "GET", `/portal/storyboard-versions/${b.versionId}`);
    expect((await read()).statusCode).toBe(404);
    expect((await as("client", "GET", `/storyboard-versions/${b.versionId}/comments`)).statusCode).toBe(404);
    expect(await listed()).not.toContain(b.versionId);
    await show(b.versionId);
    expect(await listed()).toContain(b.versionId);
    const version = ok(await read()).version;
    expect(version.frames.map((frame: { caption: string }) => frame.caption)).toEqual(["first", "second"]);
    expect(Object.keys(version.frames[0]).sort()).toEqual(["caption", "durationMs", "id", "image", "shotNumber"]);
    expect(JSON.stringify(version)).not.toContain(SECRET);
    expect(version).not.toHaveProperty("label");
    const said = ok(await as("client", "GET", `/storyboard-versions/${b.versionId}/comments`)).comments;
    expect(said.map((comment: { plainText: string }) => comment.plainText)).toEqual(["for you"]);
    const answer = ok(await as("client", "POST", `/storyboard-versions/${b.versionId}/comments`, { body: "from the client", frameId: b.frames[1] }), 201).comment;
    expect(answer).toMatchObject({ frameId: b.frames[1], plainText: "from the client" });
    // Neither the board nor a client of another project.
    expect((await as("client", "GET", `/storyboards/${b.boardId}`)).statusCode).toBe(403);
    expect((await as("client2", "GET", `/portal/storyboard-versions/${b.versionId}`)).statusCode).toBe(404);
    await show(b.versionId, false);
    expect((await read()).statusCode).toBe(404);
  });

  it("the same to a guest of the board's link, and no other board", async () => {
    const b = await shown();
    const other = await shown();
    expect(outcome(await as("pm", "POST", "/share-links", { scope: "storyboard", storyboardId: b.boardId }))).toEqual([422, "EMPTY_SCOPE"]);
    await show(b.versionId);
    await show(other.versionId);
    const made = ok(await as("pm", "POST", "/share-links", { scope: "storyboard", storyboardId: b.boardId }), 201);
    const opened = await app.inject({ method: "GET", url: `/api/v1/share/${made.token}`, headers: HEADERS });
    const body = ok(opened);
    expect(body.storyboard.version.id).toBe(b.versionId);
    expect(body.storyboard.version).not.toHaveProperty("storyboardId");
    expect([made.shareLink.scope, body.scope]).toEqual(["storyboard", "storyboard"]);
    expect(body.storyboard.comments.map((comment: { plainText: string }) => comment.plainText)).toEqual(["for you"]);
    for (const hidden of [SECRET, "team talk", "draft talk", other.versionId, other.boardId]) expect(opened.body).not.toContain(hidden);
    const listedLinks = ok(await as("pm", "GET", "/share-links?projectId=project-a")).shareLinks;
    expect(listedLinks.find((link: { id: string }) => link.id === made.shareLink.id)).toMatchObject({ scope: "storyboard", target: { type: "storyboard", name: "Cold open" } });
    ok(await as("pm", "POST", `/storyboards/${other.boardId}/archive`, { expectedRowVersion: (await boardRow(other.boardId)).rowVersion }));
    expect(outcome(await as("pm", "POST", "/share-links", { scope: "storyboard", storyboardId: other.boardId }))).toEqual([422, "EMPTY_SCOPE"]);
    await show(b.versionId, false);
    expect(ok(await app.inject({ method: "GET", url: `/api/v1/share/${made.token}`, headers: HEADERS })).storyboard).toBeNull();
  });

  const BOARD = (id: string) => ({ table: "storyboards", id }) as const;
  it.each(ORDERS)("hide × a client's note, the note first: %s", async (noteFirst) => {
    const b = await shown();
    await show(b.versionId);
    const { rowVersion } = await versionRow(b.versionId);
    const noting = () => as("client", "POST", `/storyboard-versions/${b.versionId}/comments`, { body: "late" });
    const hiding = () => as("pm", "PATCH", `/storyboard-versions/${b.versionId}/visibility`, { isClientVisible: false, expectedRowVersion: rowVersion });
    if (noteFirst) {
      const [noted, hidden] = await inOrder(BOARD(b.boardId), noting, hiding);
      expect([noted.statusCode, hidden.statusCode]).toEqual([201, 200]);
    } else {
      const [hidden, noted] = await inOrder(BOARD(b.boardId), hiding, noting);
      expect([hidden.statusCode, noted.statusCode]).toEqual([200, 404]);
    }
  });
});

describe("taking a board out as a file", () => {
  const request = (who: Who, boardId: string, body: object) => as(who, "POST", `/storyboards/${boardId}/exports`, body);

  it("asks for a PDF of a published version; only whoever asked reads it", async () => {
    const b = await board();
    const versionId = await published(b.boardId);
    const other = await published((await board()).boardId);
    const made = ok(await request("editor", b.boardId, { versionId, layout: 4 }), 202).export;
    expect(made).toMatchObject({ audience: "internal", status: "pending", layout: 4, url: null });
    expect(ok(await as("editor", "GET", `/storyboard-exports/${made.id}`)).export.id).toBe(made.id);
    expect((await as("pm", "GET", `/storyboard-exports/${made.id}`)).statusCode).toBe(404);
    expect((await request("editor", b.boardId, { versionId: other, layout: 4 })).statusCode).toBe(404);
    expect((await request("editor", b.boardId, { versionId, layout: 2 })).statusCode).toBe(400);
    expect((await request("writer", b.boardId, { versionId, layout: 1 })).statusCode).toBe(404);
  });

  it("gives a client their own copy, while the version is shown and may be downloaded", async () => {
    const b = await board();
    const versionId = await published(b.boardId);
    const flip = async (path: string, set: object) => ok(await as("pm", "PATCH", `/storyboard-versions/${versionId}/${path}`, { ...set, expectedRowVersion: (await versionRow(versionId)).rowVersion }));
    const asking = () => request("client", b.boardId, { versionId, layout: 6 });
    expect((await asking()).statusCode).toBe(404);
    await flip("visibility", { isClientVisible: true });
    expect((await asking()).statusCode).toBe(403);
    // The board's id is for asking for the file, so it comes only while they may.
    const portal = async () => ok(await as("client", "GET", `/portal/storyboard-versions/${versionId}`)).version;
    expect(await portal()).not.toHaveProperty("storyboardId");
    await flip("download-access", { clientDownloadEnabled: true });
    const { storyboardId } = await portal();
    expect(storyboardId).toBe(b.boardId);
    const made = ok(await request("client", storyboardId, { versionId, layout: 6 }), 202).export;
    expect(made.audience).toBe("client");
    await flip("download-access", { clientDownloadEnabled: false });
    expect((await as("client", "GET", `/storyboard-exports/${made.id}`)).statusCode).toBe(403);
  });

  it("lists the live shots with notes as CSV, for the team, with formulas disarmed", async () => {
    const b = await board(["=SUM(A1)"]);
    const answer = await as("editor", "GET", `/storyboards/${b.boardId}/shot-list.csv`);
    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.headers["content-type"]).toContain("text/csv");
    expect(answer.body).toContain("team only");
    expect(answer.body).not.toContain(",=SUM");
    expect((await as("client", "GET", `/storyboards/${b.boardId}/shot-list.csv`)).statusCode).toBe(403);
  });
});

describe("how many PDFs may be waiting", () => {
  it("refuses a fourth of one person on one board, and no one else's", async () => {
    const b = await board();
    const versionId = await published(b.boardId);
    const ask = (who: Who) => as(who, "POST", `/storyboards/${b.boardId}/exports`, { versionId, layout: 1 });
    const answers = await Promise.all([1, 2, 3, 4].map(() => ask("editor")));
    expect(answers.map((a) => a.statusCode).sort()).toEqual([202, 202, 202, 429]);
    expect(outcome(await ask("editor"))).toEqual([429, "STORYBOARD_EXPORT_PENDING"]);
    expect((await ask("pm")).statusCode).toBe(202);
    await handle.db.update(storyboardExports).set({ status: "ready" }).where(eq(storyboardExports.storyboardId, b.boardId));
    expect((await ask("editor")).statusCode).toBe(202);
  });
});

describe("how often a PDF may be asked for", () => {
  it.each([
    ["the team's and clients' route", "/api/v1/workspace/storyboards/x/exports"],
    ["the guests' route", "/api/v1/share/x/storyboard-versions/y/exports"],
  ])("is bounded on %s", async (_name, url) => {
    const send = () => app.inject({ method: "POST", url, payload: { versionId: randomUUID(), layout: 1 }, remoteAddress: `10.9.${url.length}.1`, headers: HEADERS });
    for (let at = 0; at < 30; at++) expect((await send()).statusCode).not.toBe(429);
    expect((await send()).statusCode).toBe(429);
  });
});

describe("a guest's PDF", () => {
  async function sharedBoard(canDownload = true) {
    const b = await board();
    const versionId = await published(b.boardId);
    const flip = async (path: string, set: object) => ok(await as("pm", "PATCH", `/storyboard-versions/${versionId}/${path}`, { ...set, expectedRowVersion: (await versionRow(versionId)).rowVersion }));
    await flip("visibility", { isClientVisible: true });
    const made = ok(await as("pm", "POST", "/share-links", { scope: "storyboard", storyboardId: b.boardId, canDownload }), 201);
    return { ...b, versionId, flip, token: made.token as string, linkId: made.shareLink.id as string };
  }
  async function guest(token: string, name = "Gina") {
    const browser = new Browser();
    expect((await browser.enter(token, { name, email: `${name.toLowerCase()}@client.test` })).statusCode).toBe(200);
    return {
      ask: (versionId: string) => browser.send("POST", `/api/v1/share/${token}/storyboard-versions/${versionId}/exports`, { layout: 4 }),
      read: (exportId: string) => browser.send("GET", `/api/v1/share/${token}/storyboard-exports/${exportId}`),
    };
  }

  it("needs both the link and the version to allow downloading", async () => {
    const closed = await sharedBoard(false);
    await closed.flip("download-access", { clientDownloadEnabled: true });
    expect((await (await guest(closed.token)).ask(closed.versionId)).statusCode).toBe(403);
    const b = await sharedBoard();
    const gina = await guest(b.token);
    expect((await gina.ask(b.versionId)).statusCode).toBe(403);
    await b.flip("download-access", { clientDownloadEnabled: true });
    const made = ok(await gina.ask(b.versionId), 202).export;
    expect(made).toMatchObject({ audience: "client", status: "pending" });
    expect(made).not.toHaveProperty("requestedById");
    expect(ok(await gina.read(made.id)).export.id).toBe(made.id);
    await b.flip("download-access", { clientDownloadEnabled: false });
    expect((await gina.read(made.id)).statusCode).toBe(403);
  });

  it("is read by the session that asked, through that link, and by nobody else", async () => {
    const [b, other] = [await sharedBoard(), await sharedBoard()];
    for (const each of [b, other]) await each.flip("download-access", { clientDownloadEnabled: true });
    const gina = await guest(b.token);
    const made = ok(await gina.ask(b.versionId), 202).export;
    expect((await (await guest(b.token, "Hal")).read(made.id)).statusCode).toBe(404);
    expect((await (await guest(other.token)).read(made.id)).statusCode).toBe(404);
    expect((await (await guest(other.token)).ask(b.versionId)).statusCode).toBe(404);
    for (const who of ["pm", "editor", "client"] as const) expect((await as(who, "GET", `/storyboard-exports/${made.id}`)).statusCode, who).toBe(404);
    const [link] = await handle.db.select().from(shareLinks).where(eq(shareLinks.id, b.linkId));
    ok(await as("pm", "DELETE", `/share-links/${b.linkId}`, { expectedRowVersion: link!.rowVersion }));
    expect((await gina.read(made.id)).statusCode).toBe(404);
    expect((await gina.ask(b.versionId)).statusCode).toBe(404);
  });
});

describe("the client's word on a board", () => {
  const GINA = { name: "Gina", email: "gina@client.test" };

  it("is taken from a seated client, who is told only the state of the version", async () => {
    const b = await board();
    const versionId = await published(b.boardId);
    const requestId = await openOn(versionId, { stage: "client", makeClientVisible: true, reviewers: [{ userId: ids.client }] });
    expect(ok(await as("client", "GET", `/portal/storyboard-versions/${versionId}`)).version).toMatchObject({ reviewStatus: "awaiting_review", openRequest: { id: requestId } });
    // A board pays nobody and is not a video to be reviewed in the queue.
    const ledger = () => handle.db.select().from(editorLedgerEntries).orderBy(asc(editorLedgerEntries.id));
    const before = await ledger();
    const queue = ok(await as("pm", "GET", "/review-queue"));
    expect(JSON.stringify(queue)).not.toContain(requestId);
    expect(ok(await decide("client", requestId), 201)).toEqual({ version: { id: versionId, reviewStatus: "approved" } });
    expect((await boardRow(b.boardId)).status).toBe("approved");
    expect(await ledger()).toEqual(before);
  });

  it("is taken from a guest whose address is proved, through the board's link and no other", async () => {
    const b = await board();
    const other = await board();
    const versionId = await published(b.boardId);
    const otherVersion = await published(other.boardId);
    ok(await as("pm", "PATCH", `/storyboard-versions/${otherVersion}/visibility`, { isClientVisible: true, expectedRowVersion: 0 }));
    const requestId = await openOn(versionId, { stage: "client", makeClientVisible: true, reviewers: [{ guestEmail: GINA.email }] });
    const link = async (storyboardId: string) => ok(await as("pm", "POST", "/share-links", { scope: "storyboard", storyboardId, canApprove: true }), 201).token as string;
    const enter = async (token: string) => {
      const browser = new Browser();
      expect((await browser.enter(token, GINA)).statusCode).toBe(200);
      expect((await browser.send("POST", `/api/v1/share/${token}/verification`, {})).statusCode).toBe(202);
      expect((await browser.send("POST", `/api/v1/share/${token}/verification/confirm`, { code: guestCodes.at(-1)!.code })).statusCode).toBe(200);
      return {
        decide: () => browser.send("POST", `/api/v1/share/${token}/review-requests/${requestId}/decisions`, { decision: "approve" }, { "idempotency-key": randomUUID() }),
        note: (id: string) => browser.send("POST", `/api/v1/share/${token}/storyboard-versions/${id}/comments`, { body: "from Gina" }),
      };
    };
    const [mine, theirs] = [await link(b.boardId), await link(other.boardId)];
    const elsewhere = await enter(theirs);
    expect((await elsewhere.decide()).statusCode).toBe(404);
    expect((await elsewhere.note(versionId)).statusCode).toBe(404);
    const gina = await enter(mine);
    expect(ok(await gina.note(versionId), 201).comment).toMatchObject({ plainText: "from Gina", frameId: null });
    expect(ok(await gina.decide(), 201)).toEqual({ version: { id: versionId, reviewStatus: "approved" } });
    expect((await versionRow(versionId)).reviewStatus).toBe("approved");
  });
});

describe("what the new lists cost", () => {
  it("is the same for one row as for many", async () => {
    const filled = async (count: number) => {
      const b = await board(Array.from({ length: count }, (_, at) => `f${at}`));
      let versionId = "";
      for (let at = 0; at < count; at++) versionId = await published(b.boardId, `v${at}`);
      ok(await as("pm", "PATCH", `/storyboard-versions/${versionId}/visibility`, { isClientVisible: true, expectedRowVersion: (await versionRow(versionId)).rowVersion }));
      for (let at = 0; at < count; at++) {
        ok(await as("pm", "POST", `/storyboard-versions/${versionId}/comments`, { body: "c", visibility: "client", frameId: b.frames[at] }), 201);
        ok(await as("pm", "POST", `/storyboards/${b.boardId}/comments`, { body: "d" }), 201);
      }
      return { ...b, versionId };
    };
    const [one, many] = [await filled(1), await filled(8)];
    const reads: [Who, (b: typeof one) => string][] = [
      ["editor", (b) => `/storyboards/${b.boardId}/versions`],
      ["editor", (b) => `/storyboards/${b.boardId}/comments`],
      ["editor", (b) => `/storyboard-versions/${b.versionId}`],
      ["editor", (b) => `/storyboard-versions/${b.versionId}/comments`],
      ["editor", (b) => `/storyboards/${b.boardId}/shot-list.csv`],
      ["client", (b) => `/portal/storyboard-versions/${b.versionId}`],
      ["client", (b) => `/storyboard-versions/${b.versionId}/comments`],
      ["editor", () => "/projects/project-a/storyboards"],
      ["client", () => "/portal/storyboards"],
    ];
    for (const [who, url] of reads) {
      const cost = (b: typeof one) => queriesOf(async () => expect((await as(who, "GET", url(b))).statusCode).toBe(200));
      const single = await cost(one);
      expect([url(one), await cost(many)]).toEqual([url(one), single]);
    }
  });
});
