/**
 * Shared harness and helpers for the split reviews integration suites (A6, A8, A8b).
 */
import { randomUUID } from "node:crypto";
import {
  clientProjectAccess,
  deliverables,
  eq,
  generateId,
  reviewDecisions,
  reviewRequests,
  tasks,
  users,
  versions,
  workflowStatuses,
  workspaceMembers,
} from "@repo/db/testing";
import { expect } from "vitest";
import type { StorageClient } from "@repo/storage";
import { analyzeTestDatabase, app, handle, inviteUser, PASSWORD, startHarnessWith, stopHarness } from "./fixtures.js";

export { stopHarness };

export type Who =
  | "owner"
  | "owner2"
  | "pm"
  | "pm2"
  | "editor"
  | "editor2"
  | "writer"
  | "client"
  | "client2"
  | "gone"
  | "gone2"
  | "leaver";

export const PEOPLE = {
  owner2: "agency_owner",
  pm: "project_manager",
  pm2: "project_manager",
  editor: "editor",
  editor2: "editor",
  writer: "scriptwriter",
  gone: "project_manager",
  gone2: "project_manager",
  leaver: "project_manager",
  client: "client_reviewer",
  client2: "client_reviewer",
} as const;

export const HEADERS = { origin: "http://localhost:3000", "x-workspace-slug": "studio-a" };
export const cookies = {} as Record<Who, string>;
export const ids = {} as Record<Who, string>;
let inProgress = "";

async function signIn(email: string) {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    headers: HEADERS,
    payload: { email, password: PASSWORD },
  });
  return [response.headers["set-cookie"] ?? []]
    .flat()
    .map((entry) => entry.split(";")[0])
    .join("; ");
}

/** Vitest reads a hook's parameters as fixtures, so this one takes none. */
export async function startReviewsHarness() {
  await startReviewsHarnessWith();
}

export async function startReviewsHarnessWith(storage?: StorageClient, serverOptions?: Parameters<typeof startHarnessWith>[3]) {
  await startHarnessWith(undefined, storage, undefined, serverOptions);
  const { db } = handle;
  for (const who of Object.keys(PEOPLE) as (keyof typeof PEOPLE)[]) {
    const email = `${who}@starship.test`;
    const user = { id: (await inviteUser({ email, name: who, headers: HEADERS })).userId };
    ids[who] = user!.id;
    await db.insert(workspaceMembers).values({
      id: `m-${who}`,
      workspaceId: "a",
      userId: user!.id,
      role: PEOPLE[who],
      clientId: who.startsWith("client") ? "client-a" : null,
    });
    cookies[who] = await signIn(email);
  }
  cookies.owner = await signIn("maya@starship.test");
  const [owner] = await db.select().from(users).where(eq(users.email, "maya@starship.test"));
  ids.owner = owner!.id;

  await db.update((await import("@repo/db/testing")).projects).set({ clientId: "client-a" }).where(
    eq((await import("@repo/db/testing")).projects.id, "project-a"),
  );
  await db.insert(clientProjectAccess).values({
    id: generateId(),
    workspaceId: "a",
    clientId: "client-a",
    memberId: "m-client",
    projectId: "project-a",
  });
  const assigned = await as("pm", "PUT", "/projects/project-a/member-assignments", { memberId: "m-editor", assigned: true });
  expect(assigned.statusCode).toBe(200);
  const categories = ["in_progress", "in_review", "changes_requested", "approved"] as const;
  await db.insert(workflowStatuses).values(
    categories.map((systemCategory, position) => ({
      id: `status-a-${systemCategory}`,
      workspaceId: "a",
      label: systemCategory,
      systemCategory,
      position: position + 1,
    })),
  );
  inProgress = "status-a-in_progress";
  await analyzeTestDatabase();
}

export function as(who: Who, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object, key: string | null = randomUUID()) {
  return app.inject({
    method,
    url: `/api/v1/workspace${url}`,
    headers: { ...HEADERS, cookie: cookies[who], ...(key && method === "POST" ? { "idempotency-key": key } : {}) },
    ...(payload ? { payload } : {}),
  });
}

/** A ready version uploaded by `uploader`, on a task assigned to the editor. */
export async function world(options: { uploader?: Who } = {}) {
  const taskId = generateId();
  const deliverableId = generateId();
  const versionId = generateId();
  await handle.db.insert(tasks).values({
    id: taskId,
    workspaceId: "a",
    projectId: "project-a",
    statusId: inProgress,
    assigneeId: ids.editor,
    title: "Hero film",
  });
  await handle.db.insert(deliverables).values({
    id: deliverableId,
    workspaceId: "a",
    projectId: "project-a",
    taskId,
    name: "Hero",
    createdById: ids[options.uploader ?? "editor"],
  });
  await handle.db.insert(versions).values({
    id: versionId,
    workspaceId: "a",
    deliverableId,
    versionNumber: 1,
    originalKey: "a/hero.mp4",
    uploadedBy: ids[options.uploader ?? "editor"],
    processingStatus: "ready",
    isClientVisible: true,
  });
  await handle.db.update(deliverables).set({ currentVersionId: versionId }).where(eq(deliverables.id, deliverableId));
  return { taskId, deliverableId, versionId };
}

export const one = async <T>(rows: Promise<T[]>) => (await rows)[0]!;
export const versionRow = (id: string) => one(handle.db.select().from(versions).where(eq(versions.id, id)));
export const requestRow = (id: string) => one(handle.db.select().from(reviewRequests).where(eq(reviewRequests.id, id)));
export const deliverableRow = (id: string) => one(handle.db.select().from(deliverables).where(eq(deliverables.id, id)));
export const decisionsOf = (requestId: string) =>
  handle.db.select().from(reviewDecisions).where(eq(reviewDecisions.requestId, requestId));
export const category = async (taskId: string) => {
  const task = await one(handle.db.select().from(tasks).where(eq(tasks.id, taskId)));
  return (await one(handle.db.select().from(workflowStatuses).where(eq(workflowStatuses.id, task.statusId)))).systemCategory;
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const json = (response: { json: () => unknown }) => response.json() as Record<string, any>;

/** Opens a request as `who` and returns its id. */
export async function open(
  w: { versionId: string },
  who: Who,
  body: { stage?: "internal" | "client"; rule?: "any" | "all"; isFinal?: boolean; reviewers: object[] },
) {
  const version = await versionRow(w.versionId);
  const response = await as(who, "POST", `/videos/versions/${w.versionId}/review-requests`, {
    stage: "internal",
    expectedRowVersion: version.rowVersion,
    ...body,
  });
  expect(response.statusCode, response.body).toBe(201);
  return json(response).reviewRequest.id as string;
}

export const decide = (who: Who, requestId: string, body: object = { decision: "approve" }, key: string | null = randomUUID()) =>
  as(who, "POST", `/review-requests/${requestId}/decisions`, body, key);
