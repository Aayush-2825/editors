/**
 * B2a: comments are stored by the frame the client sends (§9.2), a drawing from
 * outside the team is refused (Q4) and replies are one level deep (Q5).
 */
import { comments, eq, versions, videoAnnotations } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handle } from "../test/fixtures.js";
import { as, json, startReviewsHarness, stopHarness, world } from "../test/reviews-harness.js";

beforeAll(startReviewsHarness, 60_000);
afterAll(stopHarness);

const RATES = [
  { label: "23.976", fpsNum: 24000, fpsDen: 1001, ms: 75075 },
  { label: "29.97", fpsNum: 30000, fpsDen: 1001, ms: 60060 },
  { label: "25", fpsNum: 25, fpsDen: 1, ms: 72000 },
];

/** A ready version of 2000 frames at `rate`. */
async function probed(rate = RATES[0]!) {
  const w = await world();
  await handle.db
    .update(versions)
    .set({ fpsNum: rate.fpsNum, fpsDen: rate.fpsDen, durationFrames: 2000 })
    .where(eq(versions.id, w.versionId));
  return w;
}

const url = (versionId: string) => `/videos/versions/${versionId}/comments`;
const stored = (versionId: string) => handle.db.select().from(comments).where(eq(comments.versionId, versionId));

describe("comment create carries the frame", () => {
  it.each(RATES)("stores the sent frame and derives the milliseconds at $label", async (rate) => {
    const w = await probed(rate);
    const response = await as("pm", "POST", url(w.versionId), { body: "Cut here", frame: 1800 });
    expect(response.statusCode, response.body).toBe(201);
    expect(json(response).comment).toMatchObject({ frameNumber: 1800, timestampMs: rate.ms });
    expect(json(response).annotation).toBeNull();
    expect((await stored(w.versionId)).map((row) => row.frame)).toEqual([1800]);
  });

  it("keeps a general note without a frame or a time", async () => {
    const w = await probed();
    const response = await as("pm", "POST", url(w.versionId), { body: "Overall: great", frame: null });
    expect(response.statusCode, response.body).toBe(201);
    expect(json(response).comment).toMatchObject({ frameNumber: null, timestampMs: null });
    const listed = await as("pm", "GET", `/videos/versions/${w.versionId}/comments`);
    expect(json(listed).comments[0]).toMatchObject({ frameNumber: null, timestampMs: null });
  });

  it("accepts the frame equal to the duration and refuses one more", async () => {
    const w = await probed();
    expect((await as("pm", "POST", url(w.versionId), { body: "End", frame: 2000 })).statusCode).toBe(201);
    const past = await as("pm", "POST", url(w.versionId), { body: "Past", frame: 2001 });
    expect([past.statusCode, json(past).code]).toEqual([422, "FRAME_OUT_OF_RANGE"]);
    expect(await stored(w.versionId)).toHaveLength(1);
  });

  it("refuses a body in the old milliseconds shape", async () => {
    const w = await probed();
    const response = await as("pm", "POST", url(w.versionId), { body: "Old", timestampMs: 0, frameNumber: 0 });
    expect(response.statusCode).toBe(400);
    expect(await stored(w.versionId)).toHaveLength(0);
  });

  it("refuses a client's drawing and writes nothing", async () => {
    const w = await probed();
    const response = await as("client", "POST", url(w.versionId), {
      body: "Circle this",
      frame: 10,
      annotation: { aspectRatio: "16:9", elements: [{ id: "e1", type: "freedraw", x: 0.1, y: 0.1 }] },
    });
    expect([response.statusCode, json(response).code]).toEqual([422, "ANNOTATION_NOT_ACCEPTED"]);
    expect(await stored(w.versionId)).toHaveLength(0);
    expect(
      await handle.db.select().from(videoAnnotations).where(eq(videoAnnotations.versionId, w.versionId)),
    ).toHaveLength(0);
  });

  it("allows one level of replies", async () => {
    const w = await probed();
    const top = await as("pm", "POST", url(w.versionId), { body: "Top", frame: 1 });
    const reply = await as("pm", "POST", url(w.versionId), { body: "Reply", frame: null, parentId: json(top).comment.id });
    expect(reply.statusCode, reply.body).toBe(201);
    const nested = await as("pm", "POST", url(w.versionId), { body: "Nested", frame: null, parentId: json(reply).comment.id });
    expect([nested.statusCode, json(nested).code]).toEqual([422, "REPLY_DEPTH"]);
    expect(await stored(w.versionId)).toHaveLength(2);
  });

  it("decides the audience on the server", async () => {
    const w = await probed();
    const client = await as("client", "POST", url(w.versionId), { body: "From client", frame: 5, visibility: "internal" });
    expect(client.statusCode, client.body).toBe(201);
    const editor = await as("editor", "POST", url(w.versionId), { body: "From editor", frame: 5, visibility: "client" });
    expect(editor.statusCode, editor.body).toBe(201);
    const audiences = new Map((await stored(w.versionId)).map((row) => [row.plainText, row.audience]));
    expect(audiences.get("From client")).toBe("client");
    expect(audiences.get("From editor")).toBe("internal");
  });
});

describe("version detail", () => {
  it("gives staff the exact rate, the review status and who uploaded each version", async () => {
    const w = await probed();
    const response = await as("pm", "GET", `/videos/versions/${w.versionId}`);
    expect(response.statusCode, response.body).toBe(200);
    const fields = {
      fpsNum: 24000,
      fpsDen: 1001,
      durationFrames: 2000,
      reviewStatus: "draft",
      uploadedBy: { name: "editor", role: "editor" },
    };
    expect(json(response).version).toMatchObject(fields);
    expect(json(response).versions).toHaveLength(1);
    expect(json(response).versions[0]).toMatchObject(fields);
  });

  it("gives clients no uploader field", async () => {
    const w = await probed();
    const response = await as("client", "GET", `/videos/versions/${w.versionId}`);
    expect(response.statusCode, response.body).toBe(200);
    expect(json(response).version).toMatchObject({ fpsNum: 24000, durationFrames: 2000 });
    expect(response.body).not.toContain("uploadedBy");
  });
});
