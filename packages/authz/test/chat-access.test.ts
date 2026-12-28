/**
 * The channel rule in its two forms (CONVERSATIONS-PLAN §3B): `authorize(channel, "view")` and the
 * SQL condition lists and readers are filtered by. Every person × every channel gives one answer in
 * both, and it is the expected one.
 */
import {
  channelMembers,
  channels,
  chatChannelReaders,
  eq,
  projectMemberAssignments,
  clientProjectAccess,
  createRepository,
  filterAccessibleChatChannels,
  messages,
  projects,
  tasks,
  users,
  workflowStatuses,
  workspaceMembers,
  type ScopedRepository,
} from "@repo/db";
import type { TestDatabase } from "@repo/db/testing";
import type { WorkspaceRole } from "@repo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authorize } from "../src/authorize.js";
import { loadActor, loadPolicyContext } from "../src/load/index.js";
import { IDS, WS } from "../src/testing/fixtures.js";
import { seedDatabase } from "./db/seed.js";

let database: TestDatabase;
let repo: ScopedRepository;

/** channel id → who sees it. Everyone not named gets `not_found`. */
const MANAGERS = [IDS.owner, IDS.pm];
const STAFF = [...MANAGERS, IDS.editor, IDS.otherEditor, IDS.scriptwriter];
const EXPECTED: Record<string, string[]> = {
  "ch-workspace": STAFF,
  "ch-archived": STAFF,
  // p-1: the editor and scriptwriter are assigned, and the other editor has a task.
  "ch-p1": [...MANAGERS, IDS.editor, IDS.scriptwriter, IDS.otherEditor],
  "ch-client-p1": [...MANAGERS, IDS.editor, IDS.scriptwriter, IDS.client],
  // p-2: the other editor only has a task there. That opens the team's channel, not the client's.
  "ch-p2": [...MANAGERS, IDS.otherEditor],
  "ch-client-p2": MANAGERS,
  // An archived project keeps its history.
  "ch-p-old": [...MANAGERS, IDS.editor],
  // A project of another company than the client's: the grant does not count.
  "ch-client-other": MANAGERS,
  // The client's own company's project, with no grant to this contact: the company is not enough.
  "ch-client-ungranted": MANAGERS,
  // Made for another company: closed to this contact though the project is theirs. The team of p-1 keeps it.
  "ch-client-moved": [...MANAGERS, IDS.editor, IDS.scriptwriter],
  // A deleted project's channels are nobody's.
  "ch-p-gone": [],
  "ch-client-gone": [],
  "ch-dm": [IDS.editor, IDS.scriptwriter],
  "ch-dm-left": [IDS.editor],
};
const PEOPLE = [...STAFF, IDS.client, "u-removed", "u-rival"];

beforeAll(async () => {
  database = await seedDatabase("authz_chat");
  const { db } = database.migrator;
  repo = createRepository(database.runtime.db).scoped({ workspaceId: WS });
  const seed = createRepository(db).systemScope(WS, "test rows");
  await db.insert(users).values({ id: "u-removed", name: "Gone", email: "gone@starship.test" });
  await seed.insert(projects).values([
    { id: "p-old", name: "Old", status: "archived" },
    { id: "p-ungranted", name: "Ours, not shared", clientId: "c-1" },
    { id: "p-other", name: "Other company", clientId: "c-2" },
    { id: "p-gone", name: "Deleted", deletedAt: new Date(), purgeAfter: new Date(Date.now() + 86_400_000) },
  ]);
  const members = await seed.select({ id: workspaceMembers.id, userId: workspaceMembers.userId }).from(workspaceMembers);
  const member = (userId: string) => members.find((row) => row.userId === userId)!.id;
  await seed.insert(clientProjectAccess).values([
    { id: "g-other", clientId: "c-1", memberId: member(IDS.client), projectId: "p-other" },
    { id: "g-gone", clientId: "c-1", memberId: member(IDS.client), projectId: "p-gone" },
  ]);
  await seed.insert(projectMemberAssignments).values([{ id: "a-old", projectId: "p-old", memberId: member(IDS.editor) }]);
  const [status] = await seed.select({ id: workflowStatuses.id }).from(workflowStatuses).limit(1);
  await seed.insert(tasks).values({ id: "t-chat", projectId: "p-2", statusId: status!.id, assigneeId: IDS.otherEditor, title: "Cut" });

  const channel = (id: string, kind: "workspace" | "project" | "client" | "dm", projectId: string | null = null, extra: object = {}) =>
    ({ id, kind, projectId, name: id, ...(kind === "client" ? { clientId: "c-1" } : {}), ...extra });
  await seed.insert(channels).values([
    channel("ch-workspace", "workspace"),
    channel("ch-archived", "workspace", null, { isArchived: true }),
    channel("ch-p1", "project", "p-1"),
    channel("ch-client-p1", "client", "p-1"),
    channel("ch-p2", "project", "p-2"),
    channel("ch-client-p2", "client", "p-2"),
    channel("ch-p-old", "project", "p-old"),
    channel("ch-client-other", "client", "p-other"),
    channel("ch-client-ungranted", "client", "p-ungranted"),
    channel("ch-client-moved", "client", "p-1", { clientId: "c-2" }),
    channel("ch-p-gone", "project", "p-gone"),
    channel("ch-client-gone", "client", "p-gone"),
    channel("ch-dm", "dm"),
    channel("ch-dm-left", "dm"),
  ]);
  await seed.insert(channelMembers).values([
    { id: "cm-1", channelId: "ch-dm", userId: IDS.editor },
    { id: "cm-2", channelId: "ch-dm", userId: IDS.scriptwriter },
    { id: "cm-3", channelId: "ch-dm-left", userId: IDS.editor },
    { id: "cm-4", channelId: "ch-dm-left", userId: IDS.scriptwriter, leftAt: new Date() },
    // A read mark is a member row too, and opens nothing.
    { id: "cm-5", channelId: "ch-client-p2", userId: IDS.client },
    { id: "cm-6", channelId: "ch-dm", userId: "u-removed" },
  ]);
  await seed.insert(messages).values([
    { id: "msg-own", channelId: "ch-p1", authorUserId: IDS.editor, body: "mine" },
    { id: "msg-gone", channelId: "ch-p1", authorUserId: IDS.editor, body: "was", deletedAt: new Date() },
    { id: "msg-dm", channelId: "ch-dm", authorUserId: IDS.editor, body: "dm" },
  ]);
}, 60_000);

afterAll(async () => {
  await database?.drop();
});

const contextFor = async (userId: string, refs: Parameters<typeof loadPolicyContext>[2]) => {
  const actor = await loadActor(repo, { userId });
  return actor ? loadPolicyContext(repo, actor, refs) : null;
};

describe("who sees a channel", () => {
  it.each(PEOPLE)("%s: authorize and the list condition agree with the rule", async (userId) => {
    const ids = Object.keys(EXPECTED);
    const expected = ids.filter((id) => EXPECTED[id]!.includes(userId));
    const ctx = await contextFor(userId, { channelIds: ids });
    expect(ids.filter((id) => ctx !== null && authorize(ctx, { kind: "channel", id }, "view").allow), "authorize").toEqual(expected);
    const [member] = await repo.select({ role: workspaceMembers.role }).from(workspaceMembers).where(eq(workspaceMembers.userId, userId));
    const listed = await filterAccessibleChatChannels(repo, { userId, role: (member?.role ?? null) as WorkspaceRole | null }, ids.map((id) => ({ id })));
    expect(listed.map((row) => row.id), "SQL").toEqual(expected);
  });

  it("gives each channel the same people as readers", async () => {
    for (const [id, who] of Object.entries(EXPECTED)) {
      const readers = await chatChannelReaders(repo, id);
      expect(readers.map((row) => row.userId).sort(), id).toEqual([...who].sort());
    }
  });

  it("sends nothing as it happens in a channel of an archived project", async () => {
    expect(await chatChannelReaders(repo, "ch-p-old", { live: true })).toEqual([]);
  });

  it("answers 404 for every channel and message action to someone who cannot see it", async () => {
    const ctx = (await contextFor(IDS.client, { channelIds: ["ch-p1"], messageIds: ["msg-own"] }))!;
    for (const [kind, id, action] of [["channel", "ch-p1", "view"], ["channel", "ch-p1", "post"], ["message", "msg-own", "react"], ["message", "msg-own", "view"]] as const) {
      expect(authorize(ctx, { kind, id }, action), `${kind} ${action}`).toMatchObject({ allow: false, status: 404 });
    }
  });

  it("decides posting and moderation by role, author and state", async () => {
    const may = async (userId: string, kind: "channel" | "message", id: string, action: never) => {
      const ctx = (await contextFor(userId, kind === "channel" ? { channelIds: [id] } : { messageIds: [id] }))!;
      const decision = authorize(ctx, { kind, id }, action);
      return decision.allow ? "allow" : decision.reason;
    };
    const table: [string, "channel" | "message", string, string, string][] = [
      [IDS.editor, "channel", "ch-p1", "post", "allow"],
      [IDS.client, "channel", "ch-client-p1", "post", "allow"],
      [IDS.owner, "channel", "ch-archived", "post", "state"],
      [IDS.pm, "channel", "ch-p-old", "post", "state"],
      [IDS.pm, "channel", "ch-p1", "manage_channel", "allow"],
      [IDS.editor, "channel", "ch-p1", "manage_channel", "role"],
      [IDS.editor, "channel", "ch-dm", "archive", "role"],
      [IDS.editor, "message", "msg-own", "edit_message", "allow"],
      [IDS.pm, "message", "msg-own", "edit_message", "role"],
      [IDS.pm, "message", "msg-own", "delete_message", "allow"],
      [IDS.scriptwriter, "message", "msg-own", "delete_message", "role"],
      [IDS.scriptwriter, "message", "msg-dm", "delete_message", "role"],
      [IDS.pm, "message", "msg-own", "pin_message", "allow"],
      [IDS.editor, "message", "msg-gone", "edit_message", "state"],
      [IDS.editor, "message", "msg-gone", "react", "state"],
    ];
    for (const [who, kind, id, action, answer] of table) expect(await may(who, kind, id, action as never), `${who} ${action} ${id}`).toBe(answer);
  });
});
