/**
 * "Discuss with team" (CONVERSATIONS-PLAN §3, the bridge): the team's thread about a note
 * the client reads. Nothing outside may show that it exists.
 */
import { comments, eq, generateId } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handle } from "../test/fixtures.js";
import { Browser, makeLink } from "../test/guest-browser.js";
import { inOrder } from "../test/in-order.js";
import { as, ids, json, startReviewsHarness, stopHarness, versionRow, world, type Who } from "../test/reviews-harness.js";
import { scriptWorld } from "../test/script-reviews.js";

beforeAll(startReviewsHarness, 120_000);
afterAll(stopHarness);

const row = async (id: string) => (await handle.db.select().from(comments).where(eq(comments.id, id)))[0]!;
const threadsOn = async (id: string) => handle.db.select().from(comments).where(eq(comments.aboutCommentId, id));
const discuss = (who: Who, commentId: string, body = "Between us", mentions?: string[]) =>
  as(who, "POST", `/comments/${commentId}/discuss`, { body, ...(mentions ? { mentions } : {}) });
const codeOf = (response: Awaited<ReturnType<typeof as>>) => [response.statusCode, json(response).code];

/** A video with one note that the client reads, at frame 12. */
async function videoNote() {
  const set = await world();
  const list = `/videos/versions/${set.versionId}/comments`;
  const posted = await as("pm", "POST", list, { frame: 12, body: "For you", visibility: "client" });
  expect(posted.statusCode, posted.body).toBe(201);
  return { ...set, list, noteId: json(posted).comment.id as string };
}

async function scriptNote() {
  const set = await scriptWorld();
  const list = `/script-versions/${set.versionId}/comments`;
  const posted = await as("pm", "POST", list, { body: "For you", visibility: "client", blockId: null });
  expect(posted.statusCode, posted.body).toBe(201);
  return { ...set, list, noteId: json(posted).comment.id as string };
}

describe("opening the team's thread", () => {
  it("is an internal note about the client's, at its frame, and replies stay with the team", async () => {
    const { list, noteId, versionId } = await videoNote();
    const opened = await discuss("editor", noteId, "@pm can we do this?", [ids.pm]);
    expect(opened.statusCode, opened.body).toBe(201);
    const thread = json(opened).comment;
    expect(thread).toMatchObject({ aboutCommentId: noteId, visibility: "internal", frameNumber: 12, parentId: null, versionId, mentions: [{ userId: ids.pm, name: "pm" }] });

    const reply = await as("pm", "POST", list, { frame: null, body: "Yes", parentId: thread.id });
    expect(reply.statusCode, reply.body).toBe(201);
    expect((await row(json(reply).comment.id)).audience).toBe("internal");

    const team = json(await as("pm", "GET", list)).comments as { id: string; aboutCommentId?: string }[];
    expect(team.find((one) => one.id === thread.id)!.aboutCommentId).toBe(noteId);
    // A note about nothing is as it was.
    expect(Object.keys(team.find((one) => one.id === noteId)!)).not.toContain("aboutCommentId");
  });

  it("is the same on a script version", async () => {
    const { list, noteId } = await scriptNote();
    const opened = await discuss("pm", noteId);
    expect(opened.statusCode, opened.body).toBe(201);
    expect(json(opened).comment).toMatchObject({ aboutCommentId: noteId, visibility: "internal" });
    const team = json(await as("pm", "GET", list)).comments as { id: string; aboutCommentId?: string }[];
    expect(team.find((one) => one.id === json(opened).comment.id)!.aboutCommentId).toBe(noteId);
  });

  it("is refused for a note of the team, for a client, and for what is not there", async () => {
    const { list, noteId } = await videoNote();
    const internal = json(await as("pm", "POST", list, { frame: null, body: "Ours", visibility: "internal" })).comment.id as string;
    expect(codeOf(await discuss("pm", internal))).toEqual([409, "NOT_CLIENT_COMMENT"]);
    expect((await discuss("client", noteId)).statusCode).toBe(403);
    expect((await discuss("pm", generateId())).statusCode).toBe(404);
    await handle.db.update(comments).set({ deletedAt: new Date() }).where(eq(comments.id, noteId));
    expect((await discuss("pm", noteId)).statusCode).toBe(404);
    expect(await threadsOn(noteId)).toEqual([]);
  });

  it("is one per note, whoever comes first", async () => {
    for (const [first, second] of [["pm", "editor"], ["editor", "pm"]] as const) {
      const { noteId } = await videoNote();
      const [won, lost] = await inOrder({ table: "comments", id: noteId }, () => discuss(first, noteId), () => discuss(second, noteId));
      expect(won.statusCode, won.body).toBe(201);
      expect(codeOf(lost)).toEqual([409, "THREAD_EXISTS"]);
      expect((await threadsOn(noteId)).map((one) => one.authorUserId)).toEqual([ids[first]]);
    }
  });

  it("meets the note being taken back from the client, in either order", async () => {
    for (const first of ["discuss", "withdraw"] as const) {
      const { noteId } = await videoNote();
      const open = () => discuss("pm", noteId);
      const withdraw = () => as("pm", "PATCH", `/comments/${noteId}/audience`, { audience: "internal" });
      const [one, two] = await inOrder({ table: "comments", id: noteId }, first === "discuss" ? open : withdraw, first === "discuss" ? withdraw : open);
      const [opened, withdrawn] = first === "discuss" ? [one, two] : [two, one];
      expect(withdrawn.statusCode, withdrawn.body).toBe(200);
      if (first === "discuss") expect(opened.statusCode, opened.body).toBe(201);
      else expect(codeOf(opened)).toEqual([409, "NOT_CLIENT_COMMENT"]);
      expect(await threadsOn(noteId)).toHaveLength(first === "discuss" ? 1 : 0);
    }
  });

  it("never goes to the client", async () => {
    const { noteId } = await videoNote();
    const thread = json(await discuss("pm", noteId)).comment.id as string;
    const response = await as("pm", "PATCH", `/comments/${thread}/audience`, { audience: "client" });
    expect(codeOf(response)).toEqual([409, "TEAM_THREAD"]);
    expect((await row(thread)).audience).toBe("internal");
  });
});

describe("what a client and a guest can tell of it", () => {
  // Signed media URLs differ from one read to the next.
  const still = (body: string) => body.replace(/\?[^"\\]*/g, "");

  it("nothing: every one of their reads answers as it did before", async () => {
    const { list, noteId, versionId } = await videoNote();
    const guest = new Browser();
    const link = await makeLink({ deliverableId: (await versionRow(versionId)).deliverableId, canComment: true });
    expect((await guest.enter(link.token, { name: "Greta", email: "greta@outside.test" })).statusCode).toBeLessThan(300);
    const reads = [list, `/videos/versions/${versionId}`, "/projects/project-a/videos", "/portal"];
    const outside = async () => {
      const found: string[] = [];
      for (const url of reads) {
        const response = await as("client", "GET", url);
        expect(response.statusCode, `${url}: ${response.body}`).toBe(200);
        found.push(still(response.body));
      }
      const seen = await guest.view(link.token);
      expect(seen.statusCode, seen.body).toBe(200);
      found.push(still(seen.body));
      return found;
    };
    const before = await outside();

    const opened = json(await discuss("editor", noteId, "Whisper @pm", [ids.pm])).comment.id as string;
    const reply = json(await as("pm", "POST", list, { frame: null, body: "Hush", parentId: opened })).comment.id as string;

    const after = await outside();
    expect(after).toEqual(before);
    for (const body of after) for (const secret of [opened, reply, "Whisper", "Hush", "aboutCommentId"]) expect(body).not.toContain(secret);
    // Nor by asking for it: a reply to it is to a comment that is not there.
    expect((await as("client", "POST", list, { frame: null, body: "?", parentId: opened })).statusCode).toBe(404);
  });

  it("nothing on a script version", async () => {
    const { list, noteId } = await scriptNote();
    const before = (await as("client", "GET", list)).body;
    const opened = json(await discuss("pm", noteId, "Whisper")).comment.id as string;
    const after = await as("client", "GET", list);
    expect(after.body).toBe(before);
    expect(after.body).not.toContain(opened);
  });
});
