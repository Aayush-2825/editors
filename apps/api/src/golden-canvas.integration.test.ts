/**
 * Golden bodies of the creative canvas and frame drawings (OV-API-SPEC §5 and §6): what each
 * new route answers and what an outsider is given of the annotation layer, with the ids, times
 * and tokens of a run replaced by placeholders. The older contracts are in `golden-contracts`
 * and `golden-hierarchy`. To record: GOLDEN_RECORD=1.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { canvases, comments, eq, versions } from "@repo/db/testing";
import type { StorageClient } from "@repo/storage";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, handle } from "../test/fixtures.js";
import { as, HEADERS, json, startReviewsHarnessWith, stopHarness, world } from "../test/reviews-harness.js";

const FILE = new URL("../test/golden/canvas.json", import.meta.url);
const record = process.env.GOLDEN_RECORD !== undefined;
const golden: Record<string, string> = record ? {} : (JSON.parse(readFileSync(FILE, "utf8")) as Record<string, string>);

const storage = { presignGetObject: () => Promise.resolve("https://signed.test/object") } as unknown as StorageClient;
beforeAll(() => startReviewsHarnessWith(storage), 60_000);
afterAll(async () => {
  if (record) writeFileSync(FILE, `${JSON.stringify(golden, null, 2)}\n`);
  await stopHarness();
});

const at = "/projects/project-a/canvas";
const shapeId = (n: number) => `00000000-0000-4000-8000-00000000f00${n}`;

/** A body with what differs from run to run named by the order it is met in. */
function steady(body: string): string {
  const names = new Map<string, string>();
  return body
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (found) => {
      if (found.startsWith("00000000-0000-4000-8000-00000000f00")) return found;
      if (!names.has(found)) names.set(found, `<id:${names.size}>`);
      return names.get(found)!;
    })
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+Z/g, "<time>")
    .replace(/[0-9a-f]{64}/g, "<token>");
}
function same(name: string, answer: { statusCode: number; body: string }) {
  const got = `${answer.statusCode} ${steady(answer.body)}`;
  if (record) golden[name] = got;
  else expect(got, name).toBe(golden[name]);
}

describe("the recorded answers", () => {
  it("of the shape routes, sections, arrow tones, a publication and a drawing on a frame", async () => {
    await handle.db.delete(comments).where(eq(comments.workspaceId, "a"));
    await handle.db.delete(canvases).where(eq(canvases.projectId, "project-a"));
    const w = await world();
    await handle.db.update(versions).set({ fpsNum: 25, fpsDen: 1, durationFrames: 100, width: 1920, height: 1080 }).where(eq(versions.id, w.versionId));
    const card = { x: 0, y: 0, width: 320, height: 180 };
    const items = await as("pm", "POST", `${at}/items`, { items: [{ ...card, kind: "deliverable", ref: { id: w.deliverableId } }, { ...card, x: 1000, kind: "deliverable", ref: { id: w.deliverableId } }] });
    const [a, b] = (json(items).items as { id: string }[]).map((item) => item.id);
    same("POST items (section)", await as("pm", "POST", `${at}/items`, { items: [{ kind: "section", title: "Act one", tone: "one", x: -40, y: -40, width: 8000, height: 400 }] }));
    same("POST edges (tone)", await as("pm", "POST", `${at}/edges`, { fromItemId: a, toItemId: b, label: "then", tone: "two" }));

    const shapes = [
      { id: shapeId(1), kind: "stroke", color: "ink", width: "thin", points: [[1, 2], [3, 4]] },
      { id: shapeId(2), kind: "line", color: "urgent", width: "regular", from: [10, 20], to: [30, 40] },
      { id: shapeId(3), kind: "arrow", color: "attention", width: "thick", from: [50, 60], to: [70, 80] },
      { id: shapeId(4), kind: "rect", color: "success", width: "thin", x: 90, y: 10, w: 20, h: 30 },
      { id: shapeId(5), kind: "ellipse", color: "info", width: "thin", x: 400, y: 10, w: 20, h: 30 },
      { id: shapeId(6), kind: "text", color: "progress", width: "thin", x: 10, y: 300, text: "Open wide" },
    ];
    same("POST shapes", await as("pm", "POST", `${at}/shapes`, { shapes }));
    same("GET shapes", await as("pm", "GET", `${at}/shapes`));
    same("PATCH shapes", await as("pm", "PATCH", `${at}/shapes`, { shapes: [{ id: shapeId(1), expectedRowVersion: 0, z: 9 }, { id: shapeId(2), expectedRowVersion: 3 }, { id: shapeId(9), expectedRowVersion: 0 }] }));
    same("DELETE shapes", await as("pm", "DELETE", `${at}/shapes`, { shapes: [{ id: shapeId(2), expectedRowVersion: 0 }] }));
    same("POST shapes/restore", await as("pm", "POST", `${at}/shapes/restore`, { shapes: [{ id: shapeId(2), expectedRowVersion: 1 }] }));
    same("GET canvas", await as("pm", "GET", at));
    same("GET publications/preview", await as("pm", "GET", `${at}/publications/preview`));
    await as("pm", "POST", `${at}/publications`, { includeAnnotations: true });
    same("GET portal canvas", await as("client", "GET", `/portal${at}`));
    const share = json(await as("pm", "POST", "/share-links", { scope: "canvas", projectId: "project-a", mode: "review" }));
    const opened = await app.inject({ method: "GET", url: `/api/v1/share/${share.token as string}`, headers: HEADERS });
    same("GET share canvas", { statusCode: opened.statusCode, body: JSON.stringify((opened.json() as { canvas: unknown }).canvas) });

    const comment = `/videos/versions/${w.versionId}/comments`;
    same("POST comment with a drawing", await as("pm", "POST", comment, { body: "Here", frame: 25, visibility: "client", annotation: [{ kind: "rect", color: "urgent", width: "thin", x: 0.1, y: 0.2, w: 0.3, h: 0.4 }] }));
    const version = json(await as("pm", "GET", `/videos/versions/${w.versionId}`)).annotations as { workspaceId: string; authorUserId: string }[];
    same("GET version annotations", { statusCode: 200, body: JSON.stringify(version.map((row) => ({ ...row, authorUserId: "<user>" }))) });
    const listed = json(await as("client", "GET", comment)).comments as { annotations: unknown }[];
    same("GET comments as the client (annotations)", { statusCode: 200, body: JSON.stringify(listed.map((one) => one.annotations)) });
  });
});
