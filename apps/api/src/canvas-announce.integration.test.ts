/** What the API says of a board after each change to it, for those watching it (CANVAS-MODE-PLAN §11). */
import { randomUUID } from "node:crypto";
import { createAuth } from "@repo/auth";
import { canvases, comments, eq } from "@repo/db/testing";
import { canvasChangeMessageSchema, type CanvasChangeMessage } from "@repo/shared";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { domainConfig, handle } from "../test/fixtures.js";
import { cookies, HEADERS, startReviewsHarness, stopHarness } from "../test/reviews-harness.js";
import { createCanvasRoutes } from "./routes/canvas.js";

const AT = "/api/v1/workspace/projects/project-a/canvas";
const sent: CanvasChangeMessage[] = [];
/** While set, saying it fails. */
let broken = false;
const app = Fastify();

beforeAll(async () => {
  await startReviewsHarness();
  const auth = createAuth({ db: handle.db, secret: "tenant-isolation-test-secret-0123456789", baseURL: "http://localhost:4000", appURL: "http://localhost:3000", rootDomain: "localhost", nodeEnv: "test", sendEmail: async () => undefined });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(
    createCanvasRoutes({
      db: handle.db,
      auth,
      domainConfig,
      publishChange: async (message) => {
        if (broken) throw new Error("Redis is away");
        sent.push(message);
      },
    }),
  );
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app.close();
  await stopHarness();
});
beforeEach(async () => {
  await handle.db.delete(comments).where(eq(comments.workspaceId, "a"));
  await handle.db.delete(canvases).where(eq(canvases.projectId, "project-a"));
  sent.length = 0;
});

const call = (method: "POST" | "PATCH" | "DELETE", url: string, payload?: object, key: string = randomUUID()) =>
  app.inject({ method, url: `${AT}${url}`, headers: { ...HEADERS, cookie: cookies.pm, "idempotency-key": key }, ...(payload ? { payload } : {}) });
const notes = (...texts: string[]) => ({ items: texts.map((noteText) => ({ kind: "note", noteText, x: 0, y: 0, width: 320, height: 180 })) });
/** What was said since this was last asked. */
const said = () => sent.splice(0);

describe("a change to the drawings", () => {
  it("is said by id, the removed apart, and not at all when nothing changed", async () => {
    const answer = await call("POST", "/shapes", { shapes: [{ kind: "line", color: "ink", width: "thin", from: [0, 0], to: [1, 1] }] });
    const [{ id }] = (answer.json() as { shapes: [{ id: string }] }).shapes;
    const [canvas] = await handle.db.select().from(canvases).where(eq(canvases.projectId, "project-a"));
    const about = { workspaceId: "a", projectId: "project-a", canvasId: canvas!.id, itemIds: [], removedIds: [] };
    expect(said()).toEqual([{ ...about, shapeIds: [id], removedShapeIds: [] }]);
    await call("PATCH", "/shapes", { shapes: [{ id, expectedRowVersion: 9, z: 1 }] });
    expect(said()).toEqual([]);
    await call("DELETE", "/shapes", { shapes: [{ id, expectedRowVersion: 0 }] });
    expect(said()).toEqual([{ ...about, shapeIds: [], removedShapeIds: [id] }]);
    await call("POST", "/shapes/restore", { shapes: [{ id, expectedRowVersion: 1 }] });
    expect(said()).toEqual([{ ...about, shapeIds: [id], removedShapeIds: [] }]);
  });
});

describe("a change to a board", () => {
  it("is said once it is done, by id and with nothing a card holds", async () => {
    const key = randomUUID();
    const answer = await call("POST", "/items", notes("secret one", "secret two"), key);
    expect(answer.statusCode, answer.body).toBe(201);
    const [a, b] = (answer.json() as { items: { id: string }[] }).items.map((item) => item.id);
    const [canvas] = await handle.db.select().from(canvases).where(eq(canvases.projectId, "project-a"));
    const about = { workspaceId: "a", projectId: "project-a", canvasId: canvas!.id };
    const added = said();
    expect(added).toEqual([{ ...about, itemIds: [a, b], removedIds: [], shapeIds: [], removedShapeIds: [] }]);
    expect(canvasChangeMessageSchema.parse(added[0])).toEqual(added[0]);
    // The same request again changes nothing.
    expect((await call("POST", "/items", notes("secret one", "secret two"), key)).statusCode).toBe(201);
    expect(said()).toEqual([]);

    // A card that was stale or gone did not change.
    await call("PATCH", "/items", { items: [{ id: a, expectedRowVersion: 0, x: 5 }, { id: b, expectedRowVersion: 9, x: 5 }, { id: randomUUID(), expectedRowVersion: 0, x: 5 }] });
    expect(said()).toEqual([{ ...about, itemIds: [a], removedIds: [], shapeIds: [], removedShapeIds: [] }]);
    await call("PATCH", "/items", { items: [{ id: b, expectedRowVersion: 9, x: 5 }] });
    expect(said()).toEqual([]);

    // Arrows are read with the board, so a change to one names no card.
    const arrows = { ...about, itemIds: [], removedIds: [], shapeIds: [], removedShapeIds: [] };
    const drawn = (await call("POST", "/edges", { fromItemId: a, toItemId: b })).json() as { edge: { id: string } };
    expect(said()).toEqual([arrows]);
    await call("PATCH", `/edges/${drawn.edge.id}`, { expectedRowVersion: 0, label: "secret label" });
    expect(said()).toEqual([arrows]);
    // A refused change says nothing.
    expect((await call("DELETE", `/edges/${randomUUID()}?expectedRowVersion=0`)).statusCode).toBe(404);
    expect(said()).toEqual([]);
    expect((await call("DELETE", `/edges/${drawn.edge.id}?expectedRowVersion=1`)).statusCode).toBe(200);
    expect(said()).toEqual([arrows]);

    await call("DELETE", "/items", { ids: [a, randomUUID()] });
    expect(said()).toEqual([{ ...about, itemIds: [], removedIds: [a], shapeIds: [], removedShapeIds: [] }]);
    await call("DELETE", "/items", { ids: [a] });
    expect(said()).toEqual([]);
  });

  it("stands when saying it fails", async () => {
    broken = true;
    try {
      const answer = await call("POST", "/items", notes("kept"));
      expect(answer.statusCode, answer.body).toBe(201);
    } finally {
      broken = false;
    }
  });
});
