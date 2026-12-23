/**
 * Every reader of projects, videos and versions leaves deleted ones out (MASTER
 * P3-A2). One case per reader: a marked item of each kind sits beside a live one
 * that the same answer must still hold, so no case passes on an empty list.
 */
import { randomUUID } from "node:crypto";
import {
  comments,
  deliverables,
  eq,
  notifications,
  projectFiles,
  projects,
  rawFolders,
  reviewRequests,
  shareLinks,
  tasks,
  versions,
  workflowStatuses,
} from "@repo/db/testing";
import { createFakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { as, assign, grant, startHierarchyHarnessWith, userIds, type Who } from "../test/hierarchy-harness.js";
import { app, handle, stopHarness } from "../test/fixtures.js";

/** In the name of everything that is gone; no answer may hold it. */
const GONE = "Zzgone";
const LIVE = "Zzlive";
const gone = () => ({ deletedAt: new Date(), purgeAfter: new Date(Date.now() + 86_400_000) });

const ids = {
  project: `live-p-${randomUUID()}`,
  goneProject: `zzgone-p-${randomUUID()}`,
  video: `live-d-${randomUUID()}`,
  goneVideo: `zzgone-d-${randomUUID()}`,
  cut: `live-v-${randomUUID()}`,
  goneCut: `zzgone-v-${randomUUID()}`,
  inGoneProject: `zzgone-pd-${randomUUID()}`,
  versionInGoneProject: `zzgone-pv-${randomUUID()}`,
  versionOfGoneVideo: `zzgone-dv-${randomUUID()}`,
  task: `live-t-${randomUUID()}`,
  goneTask: `zzgone-t-${randomUUID()}`,
  goneFile: randomUUID(),
  goneFolder: randomUUID(),
};
const tokens = { project: "", goneProject: "" };

async function video(id: string, projectId: string, name: string, versionIds: { id: string; gone?: boolean }[], options: { gone?: boolean; taskId?: string } = {}) {
  await handle.db.insert(deliverables).values({
    id,
    workspaceId: "a",
    projectId,
    name,
    createdById: userIds.editor,
    taskId: options.taskId ?? null,
    ...(options.gone ? gone() : {}),
  });
  for (const [index, version] of versionIds.entries()) {
    await handle.db.insert(versions).values({
      id: version.id,
      workspaceId: "a",
      deliverableId: id,
      versionNumber: index + 1,
      originalKey: `workspaces/a/uploads/${version.id}/original`,
      uploadedBy: userIds.editor,
      processingStatus: "ready",
      isClientVisible: true,
      clientDownloadEnabled: true,
      ...(version.gone ? gone() : {}),
    });
  }
  await handle.db.update(deliverables).set({ currentVersionId: versionIds[0]!.id }).where(eq(deliverables.id, id));
}

async function link(projectId: string): Promise<string> {
  const response = await as("pm", "POST", "/share-links", { scope: "folder", projectId });
  expect(response.statusCode, response.body).toBe(201);
  return (response.json() as { token: string }).token;
}

beforeAll(async () => {
  await startHierarchyHarnessWith(createFakeStorage());
  const { db } = handle;
  await db.insert(workflowStatuses).values({ id: "status-readers", workspaceId: "a", label: "Doing", systemCategory: "in_progress", position: 30 });
  for (const [id, name] of [[ids.project, `${LIVE} project`], [ids.goneProject, `${GONE} project`]] as const) {
    await db.insert(projects).values({ id, workspaceId: "a", clientId: "client-a", name });
    await assign("editor", id);
    await grant(id);
  }
  const task = (id: string, projectId: string, title: string) =>
    db.insert(tasks).values({ id, workspaceId: "a", projectId, statusId: "status-readers", assigneeId: userIds.editor, title, dueAt: new Date() });
  await task(ids.task, ids.project, `${LIVE} task`);
  await task(ids.goneTask, ids.goneProject, `${GONE} task`);

  await video(ids.video, ids.project, `${LIVE} cut`, [{ id: ids.cut }, { id: ids.goneCut, gone: true }], { taskId: ids.task });
  await video(ids.goneVideo, ids.project, `${GONE} video`, [{ id: ids.versionOfGoneVideo }]);
  await video(ids.inGoneProject, ids.goneProject, `${GONE} buried`, [{ id: ids.versionInGoneProject }], { taskId: ids.goneTask });
  tokens.project = await link(ids.project);
  tokens.goneProject = await link(ids.goneProject);

  // Marked after the links, which need something to show.
  await db.update(deliverables).set(gone()).where(eq(deliverables.id, ids.goneVideo));
  await db.update(projects).set(gone()).where(eq(projects.id, ids.goneProject));

  await db.insert(rawFolders).values({ id: ids.goneFolder, workspaceId: "a", projectId: ids.goneProject, depth: 1, name: `${GONE} folder` });
  await db.insert(projectFiles).values({
    id: ids.goneFile,
    workspaceId: "a",
    projectId: ids.goneProject,
    rawFolderId: ids.goneFolder,
    name: `${GONE}.mov`,
    kind: "raw",
    mimeType: "video/quicktime",
    sizeBytes: 1,
    objectKey: `workspaces/a/uploads/${ids.goneFile}/original`,
    uploadedBy: userIds.pm,
  });
  for (const [versionId, text] of [[ids.versionInGoneProject, GONE], [ids.cut, LIVE]] as const) {
    await db.insert(comments).values({
      id: randomUUID(),
      workspaceId: "a",
      versionId,
      audience: "client",
      authorUserId: userIds.pm,
      plainText: `${text} remark`,
      body: { text: `${text} remark` },
    });
  }
  for (const [who, projectId, title] of (["owner", "editor", "client"] as const).flatMap(
    (who) => [[who, ids.goneProject, `${GONE} notice`], [who, ids.project, `${LIVE} notice`]] as const,
  )) {
    await db.insert(notifications).values({
      id: randomUUID(),
      workspaceId: "a",
      userId: userIds[who],
      type: "task_updated",
      title,
      body: title,
      projectId,
      targetType: "project",
      targetId: projectId,
      linkUrl: `/projects/${projectId}`,
      targetUrl: `/projects/${projectId}`,
    });
  }
  // What no command leaves behind, since a video with review history is not
  // deleted: the queue holds the rule itself all the same.
  for (const [deliverableId, versionId, projectId] of [
    [ids.goneVideo, ids.versionOfGoneVideo, ids.project],
    [ids.inGoneProject, ids.versionInGoneProject, ids.goneProject],
    [ids.video, ids.goneCut, ids.project],
  ] as const) {
    await db.insert(reviewRequests).values({
      id: randomUUID(),
      workspaceId: "a",
      projectId,
      deliverableId,
      versionId,
      stage: "client",
      status: "open",
      statusBefore: "draft",
      requestedBy: userIds.pm,
    });
  }
}, 90_000);
afterAll(stopHarness);

/** Null `holds`: the answer only has to leave the deleted out (a count, or a list of other things). */
type Reader = [name: string, who: Who[], url: () => string, holds: string | null];
const STAFF: Who[] = ["owner", "editor"];
const EVERY: Who[] = ["owner", "editor", "client"];

const READERS: Reader[] = [
  ["portal", ["client"], () => "/portal?limit=100", LIVE],
  ["portal tree", ["client"], () => "/portal/hierarchy", LIVE],
  ["hierarchy clients", STAFF, () => "/hierarchy/clients", null],
  ["hierarchy nodes", STAFF, () => "/hierarchy/nodes?clientId=client-a", LIVE],
  ["project list", STAFF, () => "/projects?limit=100", LIVE],
  ["videos of a project", STAFF, () => `/projects/${ids.project}/videos?limit=100`, LIVE],
  ["project workspace", STAFF, () => `/projects/${ids.project}/workspace`, null],
  ["edited videos", STAFF, () => `/projects/${ids.project}/edited`, LIVE],
  ["folder download", ["owner", "client"], () => `/projects/${ids.project}/folders/download`, null],
  ["tasks", STAFF, () => "/tasks?limit=100", LIVE],
  ["board", STAFF, () => "/tasks/kanban", LIVE],
  ["task export", STAFF, () => "/tasks/export.csv", LIVE],
  ["workload", ["owner"], () => "/workload", null],
  ["workload export", ["owner"], () => "/workload/export.csv", null],
  ["search", EVERY, () => "/search?q=Zz", LIVE],
  ["inbox", EVERY, () => "/inbox?tab=updates", LIVE],
  ["notifications", EVERY, () => "/notifications", LIVE],
  ["review queue", STAFF, () => "/review-queue", null],
  ["version comments", EVERY, () => `/videos/versions/${ids.cut}/comments`, LIVE],
  ["share link list", ["owner"], () => "/share-links?limit=100", null],
  ["channels", STAFF, () => "/channels", null],
];

describe.each(READERS)("%s", (_name, who, url, holds) => {
  it.each(who)("leaves deleted work out for %s", async (person) => {
    const response = await as(person, "GET", url());
    expect(response.statusCode, response.body).toBe(200);
    if (holds) expect(response.body, url()).toContain(holds);
    expect(response.body, url()).not.toMatch(/zzgone/i);
  });
});

describe("a page", () => {
  // The projection would drop them anyway, and leave the page short.
  it("of the portal gives deleted work no slot", async () => {
    const newest = new Date(Date.now() + 86_400_000);
    for (const id of [ids.goneVideo, ids.inGoneProject]) await handle.db.update(deliverables).set({ updatedAt: newest }).where(eq(deliverables.id, id));
    const page = (await as("client", "GET", "/portal?limit=1")).json() as { deliverables: { id: string }[] };
    expect(page.deliverables.map((row) => row.id)).toEqual([ids.video]);
  });
});

describe("the counts beside the lists", () => {
  it.each(EVERY)("the Inbox badge of %s counts no deleted project", async (who) => {
    const response = await as(who, "GET", "/inbox/count");
    expect(response.json()).toMatchObject({ counts: { updates: 1 } });
  });
});

describe("by id", () => {
  const reads = (versionId: string) => [
    `/videos/versions/${versionId}`,
    `/videos/versions/${versionId}/comments`,
    `/videos/versions/${versionId}/download`,
  ];
  it.each(EVERY)("a deleted version, video or project answers %s with 404", async (who) => {
    for (const versionId of [ids.goneCut, ids.versionOfGoneVideo, ids.versionInGoneProject]) {
      for (const url of reads(versionId)) expect((await as(who, "GET", url)).statusCode, url).toBe(404);
    }
    expect((await as(who, "GET", `/projects/${ids.goneProject}`)).statusCode).toBe(404);
  });

  it.each(STAFF)("raw previews and downloads of a deleted project are 404 for %s", async (who) => {
    for (const url of [
      `/projects/${ids.goneProject}/raw`,
      `/projects/${ids.goneProject}/raw/files/${ids.goneFile}/download`,
      `/projects/${ids.goneProject}/raw/files/${ids.goneFile}/playback`,
      `/projects/${ids.goneProject}/videos`,
      `/projects/${ids.goneProject}/files`,
    ]) {
      expect((await as(who, "GET", url)).statusCode, url).toBe(404);
    }
  });
});

describe("the share page", () => {
  const share = (token: string, rest = "") => app.inject({ method: "GET", url: `/api/v1/share/${token}${rest}` });

  it("shows the live video alone", async () => {
    const response = await share(tokens.project);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.body).toContain(LIVE);
    expect(response.body).not.toMatch(/zzgone/i);
  });

  it("serves nothing of a deleted version, video or project", async () => {
    for (const versionId of [ids.goneCut, ids.versionOfGoneVideo]) {
      expect((await share(tokens.project, `/versions/${versionId}/download`)).statusCode).toBe(404);
      expect((await share(tokens.project, `/hls/${versionId}/master.m3u8`)).statusCode).toBe(404);
    }
    const dead = await share(tokens.goneProject);
    expect(dead.body).not.toMatch(/zzgone/i);
    expect(dead.statusCode).toBe(404);
  });

  it("keeps its link for the restore", async () => {
    const rows = await handle.db.select().from(shareLinks).where(eq(shareLinks.projectId, ids.goneProject));
    expect(rows).toHaveLength(1);
  });
});

describe("storage", () => {
  it("still bills what is deleted until it is purged, and shows it as its own line", async () => {
    const usage = async () => (await as("owner", "GET", "/billing")).json() as { billedBytes: number; deletedBytes: number };
    const before = await usage();
    // In order: a deleted version, a version of a deleted video, one of a deleted project.
    for (const [versionId, bytes] of [[ids.cut, 1], [ids.goneCut, 10], [ids.versionOfGoneVideo, 100], [ids.versionInGoneProject, 1000]] as const) {
      await handle.db.update(versions).set({ sizeBytes: bytes }).where(eq(versions.id, versionId));
    }
    const after = await usage();
    expect(after.billedBytes - before.billedBytes).toBe(1111);
    // The live cut is billed and is not on the line; the file of the deleted project is.
    expect(after.deletedBytes - before.deletedBytes).toBe(1110);
    expect(before.deletedBytes).toBe(1);
  });
});
