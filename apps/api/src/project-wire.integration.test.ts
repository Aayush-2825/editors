/**
 * The rows of `projects` gain columns in P1-A (their place in the tree). The
 * responses that used to send the whole row must not: their fields are frozen.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { asOwnerA, startHarness, stopHarness } from "../test/fixtures.js";

const FIELDS = [
  "id",
  "workspaceId",
  "clientId",
  "name",
  "description",
  "status",
  "dueAt",
  "createdById",
  "createdAt",
  "updatedAt",
];
/** In order: the JSON must stay the same to the byte. */
const fieldsOf = (response: { json: () => unknown }) => Object.keys((response.json() as { project: object }).project);

beforeAll(startHarness, 120_000);
afterAll(stopHarness);

it("create, update and script conversion answer a project with the same fields as before", async () => {
  const created = await asOwnerA("POST", "/projects", { name: "Wire", clientId: "client-a" });
  expect(created.statusCode).toBe(201);
  expect(fieldsOf(created)).toEqual(FIELDS);

  const { id } = (created.json() as { project: { id: string } }).project;
  const updated = await asOwnerA("PATCH", `/projects/${id}`, { name: "Wire 2" });
  expect(updated.statusCode).toBe(200);
  expect(fieldsOf(updated)).toEqual(FIELDS);

  const script = await asOwnerA("POST", "/scripts", { title: "Wire script" });
  expect(script.statusCode).toBe(201);
  const scriptId = (script.json() as { script: { id: string } }).script.id;
  const convert = () =>
    asOwnerA("POST", `/scripts/${scriptId}/convert-to-project`, { idempotencyKey: "wire-convert-1" });
  const first = await convert();
  expect(first.statusCode).toBe(201);
  expect(fieldsOf(first)).toEqual(FIELDS);
  const replay = await convert();
  expect(replay.statusCode).toBe(200);
  expect(fieldsOf(replay)).toEqual(FIELDS);
});
