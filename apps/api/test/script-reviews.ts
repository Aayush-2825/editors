/** A script and its published version for the review suites, beside `reviews-harness.ts`. */
import { randomUUID } from "node:crypto";
import { eq, scripts, scriptVersions } from "@repo/db/testing";
import { expect } from "vitest";
import { handle } from "./fixtures.js";
import { as, ids, json, one, type Who } from "./reviews-harness.js";

export const scriptRow = (id: string) => one(handle.db.select().from(scripts).where(eq(scripts.id, id)));
export const scriptVersionRow = (id: string) => one(handle.db.select().from(scriptVersions).where(eq(scriptVersions.id, id)));

type Script = Partial<typeof scripts.$inferInsert>;
type Version = Partial<typeof scriptVersions.$inferInsert>;

export async function addVersion(scriptId: string, versionNumber: number, set: Version = {}) {
  const id = randomUUID();
  const { title } = await scriptRow(scriptId);
  await handle.db.insert(scriptVersions).values({
    id, workspaceId: "a", scriptId, versionNumber, title, label: `Draft ${versionNumber}`, content: [], createdByUserId: ids.writer, ...set,
  });
  return id;
}

/** A script of `project-a` that the scriptwriter wrote and published once. */
export async function scriptWorld(set: Script = {}, version: Version = {}) {
  const scriptId = randomUUID();
  await handle.db.insert(scripts).values({
    id: scriptId, workspaceId: "a", projectId: "project-a", title: "Opening", productionStatus: "drafted", createdByUserId: ids.writer, ...set,
  });
  return { scriptId, versionId: await addVersion(scriptId, 1, version) };
}

type Ask = { stage?: "internal" | "client"; rule?: "any" | "all"; isFinal?: boolean; reviewers: object[]; makeClientVisible?: boolean };

export async function ask(w: { versionId: string }, who: Who, body: Ask, key?: string) {
  const { rowVersion } = await scriptVersionRow(w.versionId);
  return as(who, "POST", `/script-versions/${w.versionId}/review-requests`, { stage: "internal", expectedRowVersion: rowVersion, ...body }, key);
}

/** Opens a request as `who` and returns its id. */
export async function openOnScript(w: { versionId: string }, who: Who, body: Ask) {
  const response = await ask(w, who, body);
  expect(response.statusCode, response.body).toBe(201);
  return json(response).reviewRequest.id as string;
}
