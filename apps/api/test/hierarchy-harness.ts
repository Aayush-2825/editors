/**
 * People and builders for the suites of both trees (FOLDERS-V2-AND-HIERARCHY-PLAN §14).
 * Every answer passes through `as`, which refuses an `email` or `contactEmail`
 * key at any depth, for every role.
 */
import { randomUUID } from "node:crypto";
import {
  clientProjectAccess,
  clients,
  deliverables,
  eq,
  projectContainers,
  projectFiles,
  projectMemberAssignments,
  projects,
  rawAssignments,
  rawFolders,
  tasks,
  versions,
  workspaceMembers,
} from "@repo/db/testing";
import type { StorageClient } from "@repo/storage";
import type { InjectOptions, LightMyRequestResponse } from "fastify";
import { app, handle, inviteUser, PASSWORD, startHarnessWith } from "./fixtures.js";

const PEOPLE = {
  pm: "project_manager",
  editor: "editor",
  /** An editor who holds tasks and no assignment. */
  tasked: "editor",
  writer: "scriptwriter",
  /** Of `client-a`. */
  client: "client_reviewer",
} as const;
export type Who = "owner" | keyof typeof PEOPLE;
export const WHO = ["owner", ...Object.keys(PEOPLE)] as Who[];

const HEADERS = { origin: "http://localhost:3000", "x-workspace-slug": "studio-a" };
const cookies = {} as Record<Who, string>;
export const userIds = {} as Record<Who, string>;
export const memberOf = (who: Who) => (who === "owner" ? "member-a" : `m-${who}`);

async function signIn(email: string) {
  const response = await app.inject({ method: "POST", url: "/api/auth/sign-in/email", headers: HEADERS, payload: { email, password: PASSWORD } });
  return [response.headers["set-cookie"] ?? []].flat().map((entry) => entry.split(";")[0]).join("; ");
}

/** The harness of `fixtures.ts` with one signed-in person of each kind in workspace "a". */
export const startHierarchyHarness = () => startHierarchyHarnessWith(undefined);
export async function startHierarchyHarnessWith(storage: StorageClient | undefined, serverOptions: Parameters<typeof startHarnessWith>[3] = {}) {
  await startHarnessWith(undefined, storage, undefined, { rateLimitMax: 100_000, ...serverOptions });
  for (const who of Object.keys(PEOPLE) as (keyof typeof PEOPLE)[]) {
    const email = `${who}@starship.test`;
    userIds[who] = (await inviteUser({ email, name: `Person ${who}`, headers: HEADERS })).userId;
    await handle.db.insert(workspaceMembers).values({
      id: memberOf(who),
      workspaceId: "a",
      userId: userIds[who],
      role: PEOPLE[who],
      clientId: who === "client" ? "client-a" : null,
    });
    cookies[who] = await signIn(email);
  }
  cookies.owner = await signIn("maya@starship.test");
  const [owner] = await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.id, "member-a"));
  userIds.owner = owner!.userId;
}

/** Paths to `email` and `contactEmail` keys in a JSON value. */
export function emailKeys(value: unknown, at = "$"): string[] {
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) => [
    ...(/^(contact_?)?email$/i.test(key) ? [`${at}.${key}`] : []),
    ...emailKeys(child, `${at}.${key}`),
  ]);
}

/** A request to a hierarchy route (`url` is relative to `/api/v1/workspace`). */
export async function as(
  who: Who,
  method: NonNullable<InjectOptions["method"]>,
  url: string,
  payload?: object,
  headers: Record<string, string> = method === "POST" ? { "idempotency-key": randomUUID() } : {},
): Promise<LightMyRequestResponse> {
  const response = await app.inject({
    method,
    url: `/api/v1/workspace${url}`,
    headers: { ...HEADERS, ...headers, cookie: cookies[who] },
    ...(payload ? { payload } : {}),
  });
  if (/^\/(hierarchy|portal\/hierarchy|projects\/[^/]+\/(workspace|placement|raw|edited|videos\/plan))/.test(url)) {
    const found = emailKeys(response.json());
    if (found.length > 0) throw new Error(`${method} ${url} as ${who} answers with ${found.join(", ")}`);
  }
  return response;
}

export async function makeClient(name = "Client") {
  const id = randomUUID();
  await handle.db.insert(clients).values({ id, workspaceId: "a", name });
  return id;
}

/** Rows straight into the database, so that a fixture does not depend on the commands under test. */
export async function makeContainer(input: { clientId: string | null; parent?: { id: string; depth: number }; name?: string }) {
  const id = randomUUID();
  const depth = (input.parent?.depth ?? 0) + 1;
  await handle.db.insert(projectContainers).values({
    id,
    workspaceId: "a",
    clientId: input.clientId,
    parentId: input.parent?.id ?? null,
    depth,
    name: input.name ?? `Folder ${id.slice(0, 8)}`,
  });
  return { id, depth, clientId: input.clientId };
}

export async function makeProject(input: { clientId: string | null; containerId?: string | null; name?: string }) {
  const id = randomUUID();
  await handle.db.insert(projects).values({
    id,
    workspaceId: "a",
    clientId: input.clientId,
    containerId: input.containerId ?? null,
    name: input.name ?? `Project ${id.slice(0, 8)}`,
  });
  return id;
}

/** `depth` of the new folder, so that it can be a parent itself. */
export async function makeRawFolder(input: { projectId: string; parent?: { id: string; depth: number } | undefined; name?: string; by?: Who }) {
  const id = randomUUID();
  const depth = (input.parent?.depth ?? 0) + 1;
  await handle.db.insert(rawFolders).values({
    id,
    workspaceId: "a",
    projectId: input.projectId,
    parentId: input.parent?.id ?? null,
    depth,
    name: input.name ?? `Raw ${id.slice(0, 8)}`,
    createdById: userIds[input.by ?? "pm"],
  });
  return { id, depth };
}

export async function makeRawFile(
  input: { projectId: string; folderId?: string | null; by?: Who } & Partial<Pick<typeof projectFiles.$inferInsert, "name" | "kind" | "mimeType" | "taskId" | "createdAt">>,
) {
  const id = randomUUID();
  const { folderId = null, by = "pm", ...rest } = input;
  await handle.db.insert(projectFiles).values({
    name: `${id.slice(0, 8)}.mov`,
    kind: "raw",
    mimeType: "video/quicktime",
    ...rest,
    id,
    workspaceId: "a",
    rawFolderId: folderId,
    sizeBytes: 7,
    objectKey: `workspaces/a/uploads/${id}/original`,
    uploadedBy: userIds[by],
  });
  return id;
}

export const giveRaw = (who: Who, projectId: string, target: { folder: string } | { file: string }) =>
  handle.db.insert(rawAssignments).values({
    id: randomUUID(),
    workspaceId: "a",
    projectId,
    memberId: memberOf(who),
    ...("folder" in target ? { rawFolderId: target.folder } : { projectFileId: target.file }),
  });

export const assign = (who: Who, projectId: string) =>
  handle.db.insert(projectMemberAssignments).values({ id: randomUUID(), workspaceId: "a", projectId, memberId: memberOf(who) });

export const giveTask = (who: Who, projectId: string) =>
  handle.db
    .insert(tasks)
    .values({ id: randomUUID(), workspaceId: "a", projectId, statusId: "status-a", assigneeId: userIds[who], title: "Cut" });

export const grant = (projectId: string) =>
  handle.db
    .insert(clientProjectAccess)
    .values({ id: randomUUID(), workspaceId: "a", clientId: "client-a", memberId: memberOf("client"), projectId });

/** `shared` is the only kind a client may open; the others each miss one condition. */
export const WORK = ["shared", "internal", "planned", "deletedVideo", "deletedVersion", "trashed"] as const;

export async function addVideo(projectId: string, work: (typeof WORK)[number], archived = false) {
  const id = randomUUID();
  await handle.db.insert(deliverables).values({
    id,
    workspaceId: "a",
    projectId,
    name: `Video ${id.slice(0, 8)}`,
    isArchived: archived,
    deletedAt: work === "deletedVideo" ? new Date() : null, purgeAfter: work === "deletedVideo" ? new Date() : null,
  });
  if (work === "planned") return id;
  await handle.db.insert(versions).values({
    id: `v-${id}`,
    workspaceId: "a",
    deliverableId: id,
    versionNumber: 1,
    originalKey: `k/${id}`,
    uploadedBy: userIds.pm,
    processingStatus: work === "trashed" ? "trashed" : "ready",
    isClientVisible: work !== "internal",
    deletedAt: work === "deletedVersion" ? new Date() : null, purgeAfter: work === "deletedVersion" ? new Date() : null,
  });
  return id;
}
