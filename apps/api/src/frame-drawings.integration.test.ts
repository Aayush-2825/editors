/**
 * A drawing on a video frame comes with a comment (OV-API-SPEC §1 and §5): staff make it,
 * and it is read by exactly those who read the comment.
 */
import { randomUUID } from "node:crypto";
import { comments, eq, videoAnnotations, versions } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handle } from "../test/fixtures.js";
import { Browser, makeLink } from "../test/guest-browser.js";
import { as, json, startReviewsHarness, stopHarness, world, type Who } from "../test/reviews-harness.js";

beforeAll(startReviewsHarness, 60_000);
afterAll(stopHarness);

const stroke = { kind: "stroke", color: "urgent", width: "regular", points: [[0.1, 0.2], [0.3, 0.4]] };
const word = (text: string) => ({ kind: "text", color: "ink", width: "thin", x: 0.5, y: 0.5, text });
type Drawn = { id: string; frame: number; aspectRatio: string; elements: Record<string, unknown>[] };

async function video(over: Partial<typeof versions.$inferInsert> = {}) {
  const w = await world();
  await handle.db.update(versions).set({ fpsNum: 25, fpsDen: 1, durationFrames: 2000, width: 1920, height: 800, ...over }).where(eq(versions.id, w.versionId));
  return w;
}
const at = (versionId: string) => `/videos/versions/${versionId}/comments`;
const post = (versionId: string, body: object, who: Who = "pm") => as(who, "POST", at(versionId), { body: "Here", frame: 50, ...body });
const nothingStored = async (versionId: string) => {
  expect(await handle.db.select().from(comments).where(eq(comments.versionId, versionId))).toEqual([]);
  expect(await handle.db.select().from(videoAnnotations).where(eq(videoAnnotations.versionId, versionId))).toEqual([]);
};
const outcome = (answer: { statusCode: number; json: () => unknown }) => [answer.statusCode, (answer.json() as { code?: string }).code];

/** Every drawing each reader is given of a version, by the words written in it. */
async function readBy(versionId: string) {
  const words = (drawings: Drawn[]) => drawings.flatMap((drawing) => drawing.elements.map((element) => element.text as string)).sort();
  const staff = json(await as("editor", "GET", `/videos/versions/${versionId}`)).annotations as { elements: Record<string, unknown>[] }[];
  const client = await as("client", "GET", at(versionId));
  expect(client.statusCode, client.body).toBe(200);
  const listed = json(client).comments as { annotations: Drawn[] }[];
  return { staff: words(staff as Drawn[]), client: words(listed.flatMap((comment) => comment.annotations)) };
}

describe("a drawing with a comment", () => {
  it("is kept with its frame, its time and the shape of the picture", async () => {
    const { versionId } = await video();
    const answer = await post(versionId, { annotation: [stroke, word("Tighter")] }, "editor");
    expect(answer.statusCode, answer.body).toBe(201);
    const comment = json(answer).comment as { id: string };
    expect(json(answer).annotation).toEqual({ id: expect.any(String), frame: 50, aspectRatio: "12:5", elements: [stroke, word("Tighter")] });
    const [row] = await handle.db.select().from(videoAnnotations).where(eq(videoAnnotations.versionId, versionId));
    expect(row).toMatchObject({ commentId: comment.id, frameNumber: 50, timestampMs: 2000, aspectRatio: "12:5", elements: [stroke, word("Tighter")] });
  });

  it("takes 16:9 where the picture's size is not known", async () => {
    const { versionId } = await video({ width: null, height: null, fpsNum: null, fpsDen: null });
    const answer = await post(versionId, { annotation: [stroke] });
    expect(json(answer).annotation).toMatchObject({ aspectRatio: "16:9" });
  });

  it("is read by the client only with a comment of theirs, and by nobody once it is deleted", async () => {
    const { versionId } = await video();
    const shown = json(await post(versionId, { visibility: "client", annotation: [word("MARKER shown")] })).comment as { id: string };
    await post(versionId, { visibility: "internal", annotation: [word("MARKER team")] });
    expect(await readBy(versionId)).toEqual({ staff: ["MARKER shown", "MARKER team"], client: ["MARKER shown"] });
    await handle.db.update(comments).set({ deletedAt: new Date() }).where(eq(comments.id, shown.id));
    expect(await readBy(versionId)).toEqual({ staff: ["MARKER team"], client: [] });
  });

  it("is never read without a comment to say who may", async () => {
    const { versionId } = await video();
    await handle.db.insert(videoAnnotations).values({ id: randomUUID(), workspaceId: "a", versionId, elements: [] });
    expect(json(await as("editor", "GET", `/videos/versions/${versionId}`)).annotations).toEqual([]);
  });

  it("is refused to a client and to a guest, who store nothing", async () => {
    const { versionId, deliverableId } = await video();
    const client = await post(versionId, { annotation: [stroke] }, "client");
    expect(outcome(client)).toEqual([422, "ANNOTATION_NOT_ACCEPTED"]);
    // Refused before it is read: a drawing that is none says no more.
    expect(outcome(await post(versionId, { annotation: "x" }, "client"))).toEqual([422, "ANNOTATION_NOT_ACCEPTED"]);
    const { token } = await makeLink({ deliverableId });
    const browser = new Browser();
    expect((await browser.enter(token, { name: "Gina", email: "gina@client.test" })).statusCode).toBe(200);
    const guest = await browser.send("POST", `/api/v1/share/${token}/versions/${versionId}/comments`, { body: "Here", frame: 1, annotation: [stroke] });
    expect(outcome(guest)).toEqual([422, "ANNOTATION_NOT_ACCEPTED"]);
    await nothingStored(versionId);
  });

  it("needs a frame, no parent, a shape the schema takes and no more than 256 KB", async () => {
    const { versionId } = await video();
    expect(outcome(await post(versionId, { frame: null, annotation: [stroke] }))).toEqual([422, "ANNOTATION_NEEDS_FRAME"]);
    for (const annotation of [[], [{ ...stroke, extra: 1 }], [{ ...stroke, color: "#fff" }], [{ ...stroke, points: [[2, 0]] }], Array.from({ length: 201 }, () => stroke), { elements: [stroke] }, [word("\ud800")]]) {
      expect(outcome(await post(versionId, { annotation })), JSON.stringify(annotation).slice(0, 80)).toEqual([400, "VALIDATION_ERROR"]);
    }
    const long = { ...stroke, points: Array.from({ length: 2000 }, () => [0.12345, 0.12345]) };
    expect(outcome(await post(versionId, { annotation: Array.from({ length: 8 }, () => long) }))).toEqual([422, "ANNOTATION_TOO_LARGE"]);
    await nothingStored(versionId);
    const top = json(await post(versionId, {})).comment as { id: string };
    expect(outcome(await post(versionId, { parentId: top.id, annotation: [stroke] }))).toEqual([422, "ANNOTATION_NEEDS_FRAME"]);
    expect(await handle.db.select().from(videoAnnotations).where(eq(videoAnnotations.versionId, versionId))).toEqual([]);
  });

  it("writes nothing for a comment that is refused", async () => {
    const { versionId } = await video();
    expect(outcome(await post(versionId, { frame: 2001, annotation: [stroke] }))).toEqual([422, "FRAME_OUT_OF_RANGE"]);
    await nothingStored(versionId);
    expect((await post(versionId, { parentId: randomUUID(), frame: null })).statusCode).toBe(404);
  });
});
