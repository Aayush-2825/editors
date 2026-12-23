/**
 * Who sees a container of Tree A, against a real database (FH §3): visibility
 * climbs from the projects that give a place in the tree, and from nothing else.
 */
import {
  clientProjectAccess,
  createRepository,
  deliverables,
  projectContainers,
  projectMemberAssignments,
  projects,
  tasks,
  versions,
  type ScopedRepository,
} from "@repo/db";
import type { TestDatabase } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authorize } from "../src/authorize.js";
import { loadActor, loadGuestActor, loadPolicyContext } from "../src/load/index.js";
import { IDS, WS } from "../src/testing/fixtures.js";
import { seedDatabase, UUID } from "./db/seed.js";

const uuid = (n: number) => `00000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
/** Every container, by what lies in it. */
const C = {
  outer: uuid(1), //        holds `inner`
  inner: uuid(2), //        p-1: Ed and Sam assigned, Tom only a task, the client a visible version
  taskOnly: uuid(3), //     Ed has a task in its project and no assignment
  hidden: uuid(4), //       nobody's
  quiet: uuid(5), //        Ed assigned, the client granted, nothing client-visible
  gone: uuid(6), //         the client granted; its only shared video is deleted
  goneVersion: uuid(7), //  the client granted; its only shared version is deleted
  empty: uuid(8),
  otherClient: uuid(9), //  the client granted, with visible work, under another client
  noClient: uuid(10), //    Ed assigned, the client granted, with visible work, under no client
  deleted: uuid(11),
  foreign: uuid(12), //     another workspace
} as const;
type Name = keyof typeof C;

let database: TestDatabase;
let repo: ScopedRepository;

beforeAll(async () => {
  database = await seedDatabase("authz_containers");
  repo = createRepository(database.runtime.db).scoped({ workspaceId: WS });
  const seed = createRepository(database.migrator.db).systemScope(WS, "test fixtures");
  const top = (name: Name, clientId: string | null) => ({ id: C[name], clientId, parentId: null, depth: 1, name });
  await seed.insert(projectContainers).values([
    top("outer", "c-1"),
    ...(["taskOnly", "hidden", "quiet", "gone", "goneVersion", "empty"] as const).map((name) => top(name, "c-1")),
    top("otherClient", "c-2"),
    top("noClient", null),
    { ...top("deleted", "c-1"), deletedAt: new Date(), purgeAfter: new Date() },
  ]);
  await seed.insert(projectContainers).values({ id: C.inner, clientId: "c-1", parentId: C.outer, depth: 2, name: "inner" });
  await createRepository(database.migrator.db)
    .systemScope("ws-2", "test fixtures")
    .insert(projectContainers)
    .values({ id: C.foreign, clientId: null, parentId: null, depth: 1, name: "foreign" });

  await database.migrator.pool.query(`update projects set container_id = $1 where id = 'p-1'`, [C.inner]);
  const filed = [
    ["taskOnly", "c-1"],
    ["hidden", "c-1"],
    ["quiet", "c-1"],
    ["gone", "c-1"],
    ["goneVersion", "c-1"],
    ["otherClient", "c-2"],
    ["noClient", null],
  ] as const;
  await seed.insert(projects).values(filed.map(([name, clientId]) => ({ id: `in-${name}`, name, clientId, containerId: C[name] })));
  await seed
    .insert(projectMemberAssignments)
    .values(["quiet", "noClient"].map((name) => ({ id: `as-${name}`, projectId: `in-${name}`, memberId: `m-${IDS.editor}` })));
  await seed.insert(tasks).values({ id: "t-only", projectId: "in-taskOnly", statusId: "st-in_review", assigneeId: IDS.editor, title: "T" });
  const granted = ["quiet", "gone", "goneVersion", "otherClient", "noClient"];
  await seed
    .insert(clientProjectAccess)
    .values(granted.map((name) => ({ id: `gr-${name}`, clientId: "c-1", memberId: `m-${IDS.client}`, projectId: `in-${name}` })));
  for (const name of ["taskOnly", "hidden", ...granted]) {
    await seed.insert(deliverables).values({
      id: `d-${name}`,
      projectId: `in-${name}`,
      name,
      deletedAt: name === "gone" ? new Date() : null, purgeAfter: name === "gone" ? new Date() : null,
    });
    await seed.insert(versions).values({
      id: `v-${name}`,
      deliverableId: `d-${name}`,
      versionNumber: 1,
      originalKey: `k-${name}`,
      uploadedBy: IDS.pm,
      processingStatus: "ready",
      isClientVisible: name !== "quiet",
      deletedAt: name === "goneVersion" ? new Date() : null, purgeAfter: name === "goneVersion" ? new Date() : null,
    });
  }
}, 60_000);
afterAll(() => database?.drop());

const LIVE = Object.keys(C).filter((name) => name !== "deleted" && name !== "foreign") as Name[];

async function seenBy(who: string) {
  const actor =
    who === "guest"
      ? await loadGuestActor(repo, { sessionId: UUID.guestSession, shareLinkId: "l-1" })
      : await loadActor(repo, { userId: who });
  const ctx = await loadPolicyContext(repo, actor!, { containerIds: Object.values(C) });
  const may = (action: "view" | "update" | "delete") =>
    (Object.keys(C) as Name[]).filter((name) => authorize(ctx, { kind: "project_container", id: C[name] }, action).allow);
  return { view: may("view"), change: [...new Set([...may("update"), ...may("delete")])] };
}

describe("who sees a container", () => {
  it.each([
    ["owner", IDS.owner, LIVE, LIVE],
    ["project manager", IDS.pm, LIVE, LIVE],
    ["editor: assigned projects, never those of a task", IDS.editor, ["outer", "inner", "quiet", "noClient"], []],
    ["scriptwriter", IDS.scriptwriter, ["outer", "inner"], []],
    ["editor with only a task", IDS.otherEditor, [], []],
    ["client: only work they can open, of their own client", IDS.client, ["outer", "inner"], []],
    ["guest", "guest", [], []],
  ] as const)("%s", async (_label, who, view, change) => {
    expect(await seenBy(who)).toEqual({ view, change });
  });

  it("asks nothing when no container is asked about", async () => {
    const ctx = await loadPolicyContext(repo, (await loadActor(repo, { userId: IDS.editor }))!, { projectIds: ["p-1"] });
    expect(ctx.containers.size).toBe(0);
  });
});
