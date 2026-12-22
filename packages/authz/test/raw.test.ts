/**
 * Who sees raw footage, against a real database (FH §8, §9): the list condition
 * and `authorize` give the same answer for every item and every person.
 */
import {
  createRepository,
  eq,
  isNull,
  and,
  projectFiles,
  projectMemberAssignments,
  rawAssignments,
  rawFolders,
  tasks,
  type ScopedRepository,
} from "@repo/db";
import type { TestDatabase } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authorize } from "../src/authorize.js";
import { loadActor, loadGuestActor, loadPolicyContext, visibleRawCondition } from "../src/load/index.js";
import { IDS, WS } from "../src/testing/fixtures.js";
import { seedDatabase, UUID } from "./db/seed.js";

const uuid = (n: number) => `00000000-0000-4000-b000-${String(n).padStart(12, "0")}`;
/** Tom has a task in p-1 and no assignment to it. */
const TOM = IDS.otherEditor;
const names = [
  "week", //        week ─ day ─ drone ─ raw; Tom has `day`
  "day",
  "drone",
  "deep",
  "sibling", //     beside `day`, in `week`
  "sams", //        assigned to Sam
  "deleted", //     was Tom's
  "elsewhere", //   in p-2, assigned to Tom, who has no part in p-2
  "f-root", //      files: at the root, nobody's
  "f-week",
  "f-day",
  "f-deep",
  "f-sibling",
  "f-toms", //      in `sibling`, assigned to Tom himself
  "f-task", //      a file of Tom's own task, not assigned
  "f-deleted", //   was Tom's
  "f-elsewhere",
] as const;
type Name = (typeof names)[number];
const ID = Object.fromEntries(names.map((name, n) => [name, uuid(n + 1)])) as Record<Name, string>;
const nameOf = new Map(names.map((name) => [ID[name], name]));

let database: TestDatabase;
let repo: ScopedRepository;
let seed: ScopedRepository;

const folder = (name: Name, parent: Name | null, depth: number, projectId = "p-1") => ({
  id: ID[name],
  projectId,
  parentId: parent && ID[parent],
  depth,
  name,
  createdById: IDS.pm,
});
const file = (name: Name, inside: Name | null, projectId = "p-1") => ({
  id: ID[name],
  projectId,
  rawFolderId: inside && ID[inside],
  name,
  kind: "raw" as const,
  mimeType: "video/mp4",
  sizeBytes: 1,
  objectKey: `workspaces/${WS}/uploads/${ID[name]}/original`,
  uploadedBy: IDS.pm,
});
let assignments = 100;
const assignment = (name: Name, userId: string, projectId = "p-1") => ({
  id: uuid(assignments++),
  projectId,
  memberId: `m-${userId}`,
  ...(name.startsWith("f-") ? { projectFileId: ID[name] } : { rawFolderId: ID[name] }),
});

beforeAll(async () => {
  database = await seedDatabase("authz_raw");
  repo = createRepository(database.runtime.db).scoped({ workspaceId: WS });
  seed = createRepository(database.migrator.db).systemScope(WS, "test fixtures");
  const gone = { deletedAt: new Date(), purgeAfter: new Date() };
  for (const row of [
    folder("week", null, 1),
    folder("day", "week", 2),
    folder("drone", "day", 3),
    folder("deep", "drone", 4),
    folder("sibling", "week", 2),
    folder("sams", null, 1),
    { ...folder("deleted", null, 1), ...gone },
    folder("elsewhere", null, 1, "p-2"),
  ])
    await seed.insert(rawFolders).values(row);
  await seed.insert(projectFiles).values([
    file("f-root", null),
    file("f-week", "week"),
    file("f-day", "day"),
    file("f-deep", "deep"),
    file("f-sibling", "sibling"),
    file("f-toms", "sibling"),
    { ...file("f-task", null), taskId: "t-2" },
    { ...file("f-deleted", null), ...gone },
    file("f-elsewhere", "elsewhere", "p-2"),
  ]);
  await seed.insert(rawAssignments).values([
    assignment("day", TOM),
    assignment("deleted", TOM),
    assignment("f-toms", TOM),
    assignment("f-deleted", TOM),
    assignment("elsewhere", TOM, "p-2"),
    assignment("sams", IDS.scriptwriter),
    // Even if a row ever named a client, it would open nothing.
    assignment("week", IDS.client),
  ]);
}, 60_000);
afterAll(() => database?.drop());

/** What each way of asking allows, by name; they must agree. */
async function seenBy(who: string, projectId = "p-1") {
  const actor =
    who === "guest"
      ? await loadGuestActor(repo, { sessionId: UUID.guestSession, shareLinkId: "l-1" })
      : await loadActor(repo, { userId: who });
  const isFile = (name: Name) => name.startsWith("f-");
  const ctx = await loadPolicyContext(repo, actor!, {
    rawFolderIds: names.filter((name) => !isFile(name)).map((name) => ID[name]),
    projectFileIds: names.filter(isFile).map((name) => ID[name]),
  });
  const inProject = (name: Name) => name.includes("elsewhere") === (projectId === "p-2");
  const oneByOne = names.filter(
    (name) => inProject(name) && authorize(ctx, { kind: isFile(name) ? "project_file" : "raw_folder", id: ID[name] }, "view").allow,
  );
  const seen = visibleRawCondition(ctx, projectId);
  const rows = [
    ...(await repo
      .select({ id: rawFolders.id })
      .from(rawFolders)
      .where(and(eq(rawFolders.projectId, projectId), isNull(rawFolders.deletedAt), seen?.folders))),
    ...(await repo
      .select({ id: projectFiles.id })
      .from(projectFiles)
      .where(and(eq(projectFiles.projectId, projectId), isNull(projectFiles.deletedAt), seen?.files))),
  ];
  const listed = rows.map((row) => nameOf.get(row.id)!);
  expect(listed.sort()).toEqual([...oneByOne].sort());
  return oneByOne;
}

const LIVE = names.filter((name) => !name.includes("deleted") && !name.includes("elsewhere"));
const TOMS: Name[] = ["day", "drone", "deep", "f-day", "f-deep", "f-toms"];

describe("who sees a raw folder or file", () => {
  it.each([
    ["owner", IDS.owner, LIVE],
    ["project manager", IDS.pm, LIVE],
    ["editor of the project", IDS.editor, LIVE],
    ["scriptwriter of the project", IDS.scriptwriter, LIVE],
    ["editor with only a task: what is assigned, and below it", TOM, TOMS],
    ["client", IDS.client, []],
    ["guest", "guest", []],
  ] as const)("%s", async (_label, who, view) => {
    expect(await seenBy(who)).toEqual(view);
  });

  it("an assignment gives nothing in a project the person has no part in", async () => {
    expect(await seenBy(TOM, "p-2")).toEqual([]);
    expect(await seenBy(IDS.pm, "p-2")).toEqual(["elsewhere", "f-elsewhere"]);
  });

  it("goes with the task, and comes back with the project", async () => {
    await seed.update(tasks).set({ assigneeId: IDS.editor }).where(eq(tasks.id, "t-2"));
    expect(await seenBy(TOM)).toEqual([]);
    await seed.insert(projectMemberAssignments).values({ id: "a-tom", projectId: "p-1", memberId: `m-${TOM}` });
    expect(await seenBy(TOM)).toEqual(LIVE);
    await seed.delete(projectMemberAssignments).where(eq(projectMemberAssignments.id, "a-tom"));
    await seed.update(tasks).set({ assigneeId: TOM }).where(eq(tasks.id, "t-2"));
    expect(await seenBy(TOM)).toEqual(TOMS);
  });

  it("asks nothing when no raw item is asked about", async () => {
    const ctx = await loadPolicyContext(repo, (await loadActor(repo, { userId: TOM }))!, { projectIds: ["p-1"] });
    expect([ctx.rawFolders.size, ctx.projectFiles.size]).toEqual([0, 0]);
  });
});
