/** What the two suites of RD1 share: a whole raw folder to the disk. */
import { eq, projectFiles, rawFolders, workspaces } from "@repo/db/testing";
import type { RawLinks, RawManifest, RawManifestFile } from "@repo/shared";
import { createStorageClient } from "@repo/storage";
import { expect } from "vitest";
import { analyzeTestDatabase, handle } from "./fixtures.js";
import { as, assign, giveRaw, giveTask, grant, makeProject, makeRawFile, makeRawFolder, startHierarchyHarnessWith, type Who } from "./hierarchy-harness.js";

/** Signs without a network, as production does, so a link here is a real one. */
const storage = createStorageClient({ endpoint: "http://storage.test:9000", region: "auto", bucket: "codec", accessKeyId: "test", secretAccessKey: "test-secret" });
/** Every line of the API's log. */
export const lines: string[] = [];

export let projectId: string;
export let otherProjectId: string;
export const folder = {} as Record<"day" | "drone" | "secret" | "cards" | "gone", { id: string; depth: number }>;
export const file = {} as Record<"root" | "day" | "drone" | "hidden" | "given" | "card" | "gone" | "inGone" | "elsewhere", string>;

/** One project with folders three deep, what the person with only a task was given, and what was deleted. */
export async function startFilm() {
  await startHierarchyHarnessWith(storage, { logger: { stream: { write: (line: string) => void lines.push(line) } } });
  projectId = await makeProject({ clientId: "client-a", name: "Film" });
  otherProjectId = await makeProject({ clientId: null, name: "Other film" });
  for (const who of ["editor", "writer"] as const) await assign(who, projectId);
  await giveTask("tasked", projectId);
  await grant(projectId);

  folder.day = await makeRawFolder({ projectId, name: "Day 1" });
  folder.drone = await makeRawFolder({ projectId, parent: folder.day, name: "Drone" });
  folder.secret = await makeRawFolder({ projectId, name: "Secret" });
  folder.cards = await makeRawFolder({ projectId, parent: folder.secret, name: "Cards" });
  folder.gone = await makeRawFolder({ projectId, name: "Gone" });
  file.root = await makeRawFile({ projectId, name: "root.mov" });
  file.day = await makeRawFile({ projectId, folderId: folder.day.id, name: "day.mov" });
  file.drone = await makeRawFile({ projectId, folderId: folder.drone.id, name: "drone.mov" });
  file.hidden = await makeRawFile({ projectId, folderId: folder.secret.id, name: "hidden.mov" });
  file.given = await makeRawFile({ projectId, folderId: folder.secret.id, name: "given.mov" });
  file.card = await makeRawFile({ projectId, folderId: folder.cards.id, name: "card.mov" });
  file.gone = await makeRawFile({ projectId, folderId: folder.day.id, name: "gone.mov" });
  file.inGone = await makeRawFile({ projectId, folderId: folder.gone.id, name: "in-gone.mov" });
  file.elsewhere = await makeRawFile({ projectId: otherProjectId, name: "elsewhere.mov" });
  await giveRaw("tasked", projectId, { folder: folder.day.id });
  await giveRaw("tasked", projectId, { folder: folder.cards.id });
  await giveRaw("tasked", projectId, { file: file.given });
  const gone = { deletedAt: new Date(), purgeAfter: new Date() };
  await handle.db.update(rawFolders).set(gone).where(eq(rawFolders.id, folder.gone.id));
  for (const id of [file.gone, file.inGone]) await handle.db.update(projectFiles).set(gone).where(eq(projectFiles.id, id));
  await analyzeTestDatabase();
}

export const manifest = (who: Who, query = "", id = projectId) => as(who, "GET", `/projects/${id}/raw/manifest?${query}`);
export const links = (who: Who, fileIds: string[], id = projectId) => as(who, "POST", `/projects/${id}/raw/files/download-links`, { fileIds });
export const manifestOf = async (...args: Parameters<typeof manifest>) => (await manifest(...args)).json() as RawManifest;
export const linksOf = async (...args: Parameters<typeof links>) => (await links(...args)).json() as RawLinks;

export async function whileLocked(work: () => Promise<void>) {
  const set = (status: "active" | "read_only") =>
    handle.db.update(workspaces).set({ status, lockSource: status === "active" ? null : "overdue" }).where(eq(workspaces.id, "a"));
  await set("read_only");
  try {
    await work();
  } finally {
    await set("active");
  }
}

/** Every page. */
export async function walk(who: Who, query = "", limit = 2, id = projectId) {
  const found: RawManifestFile[] = [];
  let cursor = "";
  do {
    const response = await manifest(who, `${query}&limit=${limit}${cursor}`, id);
    expect(response.statusCode, response.body).toBe(200);
    const page = response.json() as RawManifest;
    // Full but for the last: nothing was found and then taken out.
    if (page.nextCursor) expect(page.files).toHaveLength(limit);
    else expect(page.files.length).toBeLessThanOrEqual(limit);
    found.push(...page.files);
    cursor = page.nextCursor ? `&cursor=${page.nextCursor}` : "";
  } while (cursor);
  return found;
}
