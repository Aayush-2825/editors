/**
 * A comment belongs to the company its project was of when it was written, as a client channel
 * does (`chat-company`). Moving the project shows the new company nothing of the old one's talk,
 * on a video, a script, a board or a canvas, and nobody adds to it.
 */
import { randomUUID } from "node:crypto";
import { canvasPublications, clients, comments, eq, workspaceMembers } from "@repo/db/testing";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { handle } from "../test/fixtures.js";
import { Browser, makeLink } from "../test/guest-browser.js";
import { inOrder } from "../test/in-order.js";
import { as, ids, json, startReviewsHarness, stopHarness, versionRow, world, type Who } from "../test/reviews-harness.js";
import { scriptWorld } from "../test/script-reviews.js";

const ok = async (who: Who, method: "GET" | "POST" | "PUT" | "PATCH", url: string, payload?: object) => {
  const response = await as(who, method, url, payload);
  expect(response.statusCode, `${method} ${url} ${response.body}`).toBeLessThan(300);
  return json(response);
};
const refusal = (response: { statusCode: number; body: string }) => [response.statusCode, (JSON.parse(response.body) as { code?: string }).code];

const PROJECT = "project-a";
// A move withdraws what was published, and a publication is read by its own company alone
// (canvas-company-move). Here the question is whose notes are read, so the publication is put on
// show as the new company's, the old notes still on it: their company has to answer by itself.
const move = async (clientId: string | null) => {
  await ok("owner", "PATCH", `/projects/${PROJECT}`, { clientId });
  await handle.db.update(canvasPublications).set({ withdrawnAt: null, clientId }).where(eq(canvasPublications.projectId, PROJECT));
};
const moveToB = async () => {
  await move("client-beta");
  await ok("owner", "PUT", `/projects/${PROJECT}/client-access`, { memberId: "m-client2", granted: true });
};

const KINDS = ["video", "script", "storyboard", "canvas"] as const;
type Kind = (typeof KINDS)[number];

/** Where the notes of one thing shown to the client are read and written. */
let notes: Record<Kind, string>;
let video: Awaited<ReturnType<typeof world>>;
let scriptId: string;
let boardId: string;

/** What company A's contact wrote, what the team answered them, and a note the team keeps. */
interface Talk {
  theirs: string;
  answer: string;
  internal: string;
}
const said = {} as Record<Kind, Talk>;

const body = (kind: Kind, text: string, over: object = {}) => ({ body: text, ...(kind === "video" ? { frame: 0 } : {}), ...over });
const write = (who: Who, kind: Kind, text: string, over: object = {}) => as(who, "POST", notes[kind], body(kind, text, over));
const written = async (who: Who, kind: Kind, text: string, over: object = {}) => {
  const response = await write(who, kind, text, over);
  expect(response.statusCode, response.body).toBe(201);
  return json(response).comment.id as string;
};
const read = async (who: Who, kind: Kind) =>
  (await ok(who, "GET", notes[kind])).comments as { id: string; replyCount?: number; _perm?: { actions: string[]; denied?: Record<string, string> } }[];
const textsOf = async (who: Who, kind: Kind) => JSON.stringify(await read(who, kind));

async function talk(kind: Kind): Promise<Talk> {
  const theirs = await written("client", kind, `SECRET ${kind} from company A`);
  const answer = await written("pm", kind, `SECRET ${kind} answer to company A`, { parentId: theirs });
  const internal = await written("pm", kind, `team only ${kind}`);
  return { theirs, answer, internal };
}

beforeAll(async () => {
  await startReviewsHarness();
  await handle.db.insert(clients).values({ id: "client-beta", workspaceId: "a", name: "Company B" });
  await handle.db.update(workspaceMembers).set({ clientId: "client-beta" }).where(eq(workspaceMembers.id, "m-client2"));

  video = await world();
  const script = await scriptWorld({}, { isClientVisible: true, content: [] });
  scriptId = script.scriptId;
  boardId = (await ok("pm", "POST", `/projects/${PROJECT}/storyboards`, { title: "Cold open" })).storyboard.id as string;
  await ok("pm", "POST", `/storyboards/${boardId}/frames`, { caption: "first" });
  const boardVersion = (await ok("editor", "POST", `/storyboards/${boardId}/versions`, { label: "One" })).version.id as string;
  await ok("pm", "PATCH", `/storyboard-versions/${boardVersion}/visibility`, { isClientVisible: true, expectedRowVersion: 0 });
  await ok("pm", "POST", `/projects/${PROJECT}/canvas/items`, { items: [{ kind: "deliverable", ref: { id: video.deliverableId }, x: 0, y: 0, width: 320, height: 180 }] });
  const publication = (await ok("pm", "POST", `/projects/${PROJECT}/canvas/publications`, {})).publication.id as string;

  notes = {
    video: `/videos/versions/${video.versionId}/comments`,
    script: `/script-versions/${script.versionId}/comments`,
    storyboard: `/storyboard-versions/${boardVersion}/comments`,
    canvas: `/canvas-publications/${publication}/comments`,
  };
  for (const kind of KINDS) said[kind] = await talk(kind);
}, 120_000);
afterAll(stopHarness);
afterEach(async () => {
  await move("client-a");
});

describe.each(KINDS)("notes on a %s of a project moved from company A to company B", (kind) => {
  it("B reads nothing written for A", async () => {
    await moveToB();
    expect(await textsOf("client2", kind)).not.toContain("SECRET");
    expect((await read("client2", kind)).map((note) => note.id)).not.toContain(said[kind].theirs);
  });

  it("B neither answers nor resolves A's thread", async () => {
    await moveToB();
    expect(refusal(await write("client2", kind, "from B", { parentId: said[kind].theirs }))).toEqual([404, "COMMENT_NOT_FOUND"]);
    expect((await as("client2", "POST", `/comments/${said[kind].theirs}/resolve`)).statusCode).toBe(404);
  });

  it("A reads and writes nothing once the project is gone from them", async () => {
    await moveToB();
    expect((await as("client", "GET", notes[kind])).statusCode).toBe(404);
    expect((await write("client", kind, "still A")).statusCode).toBe(404);
    expect((await as("client", "POST", `/comments/${said[kind].theirs}/resolve`)).statusCode).toBe(404);
  });

  it("the team reads A's thread and writes nothing for the client into it", async () => {
    await moveToB();
    const before = await read("pm", kind);
    expect(before.map((note) => note.id)).toEqual(expect.arrayContaining([said[kind].theirs, said[kind].answer]));
    const theirs = before.find((note) => note.id === said[kind].theirs);
    // A canvas note carries no `_perm`.
    if (theirs?._perm) expect(theirs._perm.denied).toMatchObject({ comment: "state", change_audience: "state" });

    expect(refusal(await write("pm", kind, "after the move", { parentId: said[kind].theirs }))).toEqual([409, "COMMENT_COMPANY_CHANGED"]);
    expect(refusal(await as("pm", "PATCH", `/comments/${said[kind].internal}/audience`, { audience: "client" }))).toEqual([409, "COMMENT_COMPANY_CHANGED"]);
    // Among themselves the team goes on.
    await written("pm", kind, "between us", { parentId: said[kind].internal });
  });

  it("B has talk of its own, which A does not read when the project returns", async () => {
    await moveToB();
    const theirs = await written("client2", kind, `from company B on ${kind}`);
    await written("pm", kind, `answer to B on ${kind}`, { parentId: theirs });
    expect((await read("client2", kind)).map((note) => note.id)).toContain(theirs);
    // A page is filled from B's own notes: A's older ones take no place in it.
    const [first] = (await ok("client2", "GET", `${notes[kind]}?limit=1`)).comments as { plainText: string }[];
    expect(first?.plainText).toContain("company B");

    await move("client-a");
    const seen = await textsOf("client", kind);
    expect(seen).toContain(`SECRET ${kind} from company A`);
    expect(seen).not.toContain("company B");
    expect(seen).not.toContain("answer to B");
    expect(refusal(await write("client", kind, "into B's", { parentId: theirs }))).toEqual([404, "COMMENT_NOT_FOUND"]);
  });
});

describe("outside the team, by a link made after the move", () => {
  const entered = async (token: string) => {
    const browser = new Browser();
    expect((await browser.enter(token, { name: "Bo", email: `${randomUUID()}@beta.test` })).statusCode).toBe(200);
    return browser;
  };

  it("a guest reads and answers nothing written for A", async () => {
    await moveToB();
    const links = [
      await makeLink({ deliverableId: video.deliverableId }),
      await makeLink({ scopeType: "script", deliverableId: null, scriptId }),
      await makeLink({ scopeType: "storyboard", deliverableId: null, storyboardId: boardId }),
      await makeLink({ scopeType: "canvas", deliverableId: null, projectId: null, canvasId: await canvasId() }),
    ];
    for (const { token } of links) {
      const answer = await (await entered(token)).view(token);
      expect(answer.statusCode, answer.body).toBe(200);
      expect(answer.body).not.toContain("SECRET");
    }
    const guest = await entered(links[0]!.token);
    expect(refusal(await guest.send("POST", `/api/v1/share/${links[0]!.token}/versions/${video.versionId}/comments`, { body: "hi", frame: 0, parentId: said.video.theirs }))).toEqual([404, "COMMENT_NOT_FOUND"]);
  });
});

describe("the names a client may mention", () => {
  it("do not tell B who wrote to A", async () => {
    // An editor is named to a client only for having written to them: `editor2` did, to A alone.
    const w = await world();
    const url = `/videos/versions/${w.versionId}`;
    await ok("owner", "PUT", `/projects/${PROJECT}/member-assignments`, { memberId: "m-editor2", assigned: true });
    const top = (await ok("client", "POST", `${url}/comments`, { body: "from A", frame: 0 })).comment.id as string;
    await ok("editor2", "POST", `${url}/comments`, { body: "to A", frame: 0, parentId: top });
    const names = async (who: Who) => (await ok(who, "GET", `${url}/mention-candidates`)).candidates.map((one: { userId: string }) => one.userId) as string[];
    expect(await names("client")).toContain(ids.editor2);
    await moveToB();
    expect((await versionRow(w.versionId)).isClientVisible).toBe(true);
    expect(await names("client2")).not.toContain(ids.editor2);
  });
});

async function canvasId() {
  const [row] = await handle.db.select({ id: comments.canvasId }).from(comments).where(eq(comments.id, said.canvas.theirs));
  return row!.id;
}

describe("a move between the route's decision and the write", () => {
  /** The move is served first; the write was allowed before it and looks again under the lock. */
  const moveThen = async <T>(write: () => PromiseLike<T>) => (await inOrder({ table: "projects", id: PROJECT }, () => move("client-beta"), write))[1];

  it("the team's reply to A's thread is refused", async () => {
    const response = await moveThen(() => write("pm", "video", "too late", { parentId: said.video.theirs }));
    expect(refusal(response)).toEqual([409, "COMMENT_COMPANY_CHANGED"]);
  });

  it("A's new note is refused as on a video that is gone", async () => {
    const response = await moveThen(() => write("client", "video", "too late"));
    expect(response.statusCode, response.body).toBe(404);
  });

  it("an internal note is not shared into the new company's sight", async () => {
    const response = await moveThen(() => as("pm", "PATCH", `/comments/${said.video.internal}/audience`, { audience: "client" }));
    expect(refusal(response)).toEqual([409, "COMMENT_COMPANY_CHANGED"]);
  });
});
