/**
 * P4-B1 (CONVERSATIONS-PLAN §3): a person can be mentioned only if they may see that
 * comment. The oracle does not ask the code that decides it: it writes a comment, asks
 * each person's own list whether they read it, and cuts that by the client's row.
 */
import { clientProjectAccess, clients, commentMentions, comments, eq, generateId, inArray, scriptMembers, users, versions, waitForLockWaits, workspaceMembers } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, handle, inviteUser, PASSWORD } from "../test/fixtures.js";
import { Browser, makeLink } from "../test/guest-browser.js";
import { inOrder } from "../test/in-order.js";
import { queriesOf } from "../test/queries.js";
import { as, cookies, HEADERS, ids, json, startReviewsHarness, stopHarness, versionRow, world, type Who } from "../test/reviews-harness.js";
import { addVersion, scriptVersionRow, scriptWorld } from "../test/script-reviews.js";

/** Beside the harness's people: a contact of another client who was given the same project. */
type Person = Who | "stranger";
const everyone = () => Object.keys(ids) as Person[];
const staff = (who: Person) => who !== "stranger" && who !== "client" && who !== "client2";
const managers: readonly Person[] = ["owner", "owner2", "pm", "pm2", "gone", "gone2"];

beforeAll(async () => {
  await startReviewsHarness();
  await handle.db.insert(clients).values({ id: "client-other", workspaceId: "a", name: "Other" });
  const email = "stranger@starship.test";
  (ids as Record<string, string>).stranger = (await inviteUser({ email, name: "stranger", headers: HEADERS })).userId;
  await handle.db.insert(workspaceMembers).values({ id: "m-stranger", workspaceId: "a", userId: (ids as Record<string, string>).stranger!, role: "client_reviewer", clientId: "client-other" });
  await handle.db.insert(clientProjectAccess).values({ id: generateId(), workspaceId: "a", clientId: "client-other", memberId: "m-stranger", projectId: "project-a" });
  const signIn = await app.inject({ method: "POST", url: "/api/auth/sign-in/email", headers: HEADERS, payload: { email, password: PASSWORD } });
  (cookies as Record<string, string>).stranger = [signIn.headers["set-cookie"] ?? []].flat().map((entry) => entry.split(";")[0]).join("; ");
  // Gone from the workspace: the account stays.
  await handle.db.delete(workspaceMembers).where(eq(workspaceMembers.id, "m-leaver"));
}, 120_000);
afterAll(stopHarness);

type Audience = "internal" | "client";

/** One thing to comment on: where its comments are listed, posted and mentioned. */
interface Subject {
  readonly list: string;
  readonly post: string;
  readonly candidates: string;
  readonly audiences: readonly Audience[];
  /** The columns of a comment on it. */
  readonly row: Partial<typeof comments.$inferInsert>;
  /** Takes no comment at all, whoever is named. */
  readonly closed?: boolean;
  /** What a post needs beside the body. */
  readonly extra: (audience: Audience, author: Person) => object;
}

const onVersion = async (set: { isClientVisible: boolean }): Promise<Subject> => {
  const { versionId } = await world();
  if (!set.isClientVisible) await handle.db.execute((await import("@repo/db/testing")).sql`update versions set is_client_visible = false where id = ${versionId}`);
  const path = `/videos/versions/${versionId}`;
  return {
    list: `${path}/comments`,
    post: `${path}/comments`,
    candidates: `${path}/mention-candidates`,
    audiences: ["internal", "client"],
    row: { versionId },
    extra: (audience, author) => ({ frame: 1, ...(managers.includes(author) ? { visibility: audience } : {}) }),
  };
};

const onTask = async (): Promise<Subject> => {
  const { taskId } = await world();
  const path = `/tasks/${taskId}`;
  return { list: `${path}/comments`, post: `${path}/comments`, candidates: `${path}/mention-candidates`, audiences: ["internal"], row: { taskId }, extra: () => ({}) };
};

const onDraft = async (visibility: "workspace" | "project" | "restricted"): Promise<Subject> => {
  const { scriptId } = await scriptWorld({ visibility });
  if (visibility === "restricted") await handle.db.insert(scriptMembers).values({ workspaceId: "a", scriptId, userId: ids.editor2 });
  const path = `/scripts/${scriptId}`;
  return {
    list: path,
    post: `${path}/comments`,
    candidates: `${path}/mention-candidates`,
    audiences: ["internal"],
    row: { scriptId, scriptBlockId: "intro" },
    extra: () => ({ blockId: "intro" }),
  };
};

const onScriptVersion = async (set: { isClientVisible?: boolean; archived?: boolean }): Promise<Subject> => {
  const { scriptId, versionId } = await scriptWorld(set.archived ? { archivedAt: new Date() } : {}, { isClientVisible: set.isClientVisible ?? true });
  const path = `/script-versions/${versionId}`;
  return {
    list: `${path}/comments`,
    post: `${path}/comments`,
    candidates: `${path}/mention-candidates`,
    audiences: ["internal", "client"],
    row: { scriptId, scriptVersionId: versionId },
    closed: set.archived === true,
    extra: (audience, author) => (managers.includes(author) ? { visibility: audience } : {}),
  };
};

const SUBJECTS: readonly [string, () => Promise<Subject>][] = [
  ["a video version the client sees", () => onVersion({ isClientVisible: true })],
  ["a video version hidden from the client", () => onVersion({ isClientVisible: false })],
  ["a task", onTask],
  ["a script's draft, the workspace's", () => onDraft("workspace")],
  ["a script's draft, the project's", () => onDraft("project")],
  ["a script's draft, shared by name", () => onDraft("restricted")],
  ["a script version the client sees", () => onScriptVersion({})],
  ["a hidden script version", () => onScriptVersion({ isClientVisible: false })],
  ["a version of an archived script", () => onScriptVersion({ archived: true })],
];

async function seed(subject: Subject, audience: Audience, author: Person, over: Partial<typeof comments.$inferInsert> = {}) {
  const id = generateId();
  await handle.db.insert(comments).values({ id, workspaceId: "a", authorUserId: ids[author as Who], body: { type: "doc" }, plainText: "seeded", audience, ...subject.row, ...over });
  return id;
}

/** Who reads this comment in their own list of it. */
async function readers(subject: Subject, commentId: string) {
  const found: Person[] = [];
  for (const who of everyone()) {
    const response = await as(who as Who, "GET", subject.list);
    if (response.statusCode === 200 && response.body.includes(commentId)) found.push(who);
  }
  return found;
}

const candidatesFor = async (subject: Subject, audience: Audience, author: Person, q = "") => {
  const response = await as(author as Who, "GET", `${subject.candidates}?audience=${audience}${q ? `&q=${q}` : ""}`);
  expect(response.statusCode, response.body).toBe(200);
  return json(response).candidates as { userId: string; name: string; role: string; kind: string }[];
};
const nameOf = (userId: string) => everyone().find((who) => ids[who as Who] === userId)!;

const post = (subject: Subject, audience: Audience, author: Person, mentions: string[], body = "Look", parentId?: string) =>
  as(author as Who, "POST", subject.post, { ...subject.extra(audience, author), body, mentions, ...(parentId ? { parentId } : {}) });

const mentionedOn = async (commentId: string) => (await handle.db.select().from(commentMentions).where(eq(commentMentions.commentId, commentId))).map((row) => row.userId).sort();
const written = async (subject: Subject) => (await handle.db.select().from(comments)).filter((row) => Object.entries(subject.row).every(([key, value]) => row[key as keyof typeof row] === value)).length;

describe("the candidate oracle", () => {
  it.each(SUBJECTS)("%s: the list, and what a post accepts, are exactly who reads the comment", async (_name, make) => {
    const subject = await make();
    // The team's writer of a client note: one of the people a client may mention.
    if (subject.audiences.includes("client")) await seed(subject, "client", "editor");

    for (const audience of subject.audiences) {
      const probe = await seed(subject, audience, "pm");
      const seen = await readers(subject, probe);
      expect(seen).toContain("pm");

      // The team: whoever reads it.
      for (const author of ["pm", "editor"] as const) {
        const may = await as(author, "GET", subject.list);
        if (may.statusCode !== 200) continue;
        const listed = await candidatesFor(subject, audience, author);
        expect(listed.map((one) => nameOf(one.userId)).sort(), `${author} ${audience}`).toEqual([...seen].sort());
      }
      // A client: of those, the managers, the team who wrote to the client here, and their own colleagues.
      let expectedForClient: Person[] = [];
      if (audience === "client" && seen.includes("client")) {
        const wrote = new Set(
          (await handle.db.select().from(comments)).filter((row) => row.audience === "client" && Object.entries(subject.row).every(([key, value]) => row[key as keyof typeof row] === value)).map((row) => row.authorUserId),
        );
        expectedForClient = seen.filter((who) => managers.includes(who) || (staff(who) && wrote.has(ids[who as Who])) || who === "client" || who === "client2");
        const listed = await candidatesFor(subject, audience, "client");
        expect(listed.map((one) => nameOf(one.userId)).sort(), "client").toEqual([...expectedForClient].sort());
      }

      // Submit accepts exactly that set.
      const authors: [Person, Person[]][] = [["pm", seen], ...(expectedForClient.length > 0 ? [["client", expectedForClient] as [Person, Person[]]] : [])];
      for (const [author, expected] of authors) {
        for (const who of everyone()) {
          const before = await written(subject);
          const response = await post(subject, audience, author, [ids[who as Who]]);
          if (subject.closed) {
            expect([response.statusCode, json(response).code]).toEqual([409, "SCRIPT_ARCHIVED"]);
          } else if (expected.includes(who)) {
            expect(response.statusCode, `${author} mentions ${who} (${audience}): ${response.body}`).toBe(201);
            expect(await mentionedOn(json(response).comment.id)).toEqual([ids[who as Who]]);
          } else {
            expect([response.statusCode, json(response).code], `${author} mentions ${who} (${audience})`).toEqual([422, "MENTION_NOT_VISIBLE"]);
            expect(await written(subject)).toBe(before);
          }
        }
      }
    }
  }, 120_000);

  it("is the same for a reply by someone who may not choose the audience", async () => {
    const subject = await onVersion({ isClientVisible: true });
    const parent = await seed(subject, "client", "pm");
    expect((await post(subject, "client", "editor", [ids.client], "Look", parent)).statusCode).toBe(201);
    // Their own new note is the team's, so no client can be named in it.
    const own = await post(subject, "internal", "editor", [ids.client]);
    expect([own.statusCode, json(own).code]).toEqual([422, "MENTION_NOT_VISIBLE"]);
  });

  it("never offers a client the team's list, whatever they ask for", async () => {
    const subject = await onVersion({ isClientVisible: true });
    const listed = await candidatesFor(subject, "internal", "client");
    expect(listed.map((one) => nameOf(one.userId)).sort()).toEqual(["client", "gone", "gone2", "owner", "owner2", "pm", "pm2"]);
  });
});

describe("what a mention may not tell", () => {
  it("answers an unknown id, another workspace's, a removed person and an unseen one with the same bytes", async () => {
    const subject = await onVersion({ isClientVisible: true });
    const owner = (await handle.db.select().from(users).where(eq(users.email, "owner@borealis.test")))[0]!.id;
    const answers = new Set<string>();
    for (const id of ["nobody", owner, ids.leaver, ids.editor2, ids.client2]) {
      const response = await post(subject, "internal", "pm", [id]);
      answers.add(`${response.statusCode} ${response.body}`);
    }
    // One good name beside a bad one changes nothing.
    const mixed = await post(subject, "internal", "pm", [ids.editor, ids.editor2]);
    answers.add(`${mixed.statusCode} ${mixed.body}`);
    expect([...answers]).toHaveLength(1);
    expect([...answers][0]).toContain("MENTION_NOT_VISIBLE");
  });

  it("gives no address, not even of someone whose name is one", async () => {
    const subject = await onVersion({ isClientVisible: true });
    await handle.db.update(users).set({ name: "pm2.person@starship.test" }).where(eq(users.id, ids.pm2));
    try {
      const response = await as("client", "GET", subject.candidates);
      expect(response.statusCode).toBe(200);
      expect(response.body).not.toContain("@");
      expect(response.body.toLowerCase()).not.toContain("email");
      for (const one of json(response).candidates) expect(Object.keys(one).sort()).toEqual(["kind", "name", "role", "userId"]);
    } finally {
      await handle.db.update(users).set({ name: "pm2" }).where(eq(users.id, ids.pm2));
    }
  });

  it("gives no handle without a dot either", async () => {
    const subject = await onVersion({ isClientVisible: true });
    await handle.db.update(users).set({ name: "pm2@internal" }).where(eq(users.id, ids.pm2));
    try {
      const response = await as("client", "GET", subject.candidates);
      expect(response.statusCode).toBe(200);
      expect(response.body).not.toContain("@");
      expect(json(response).candidates.map((one: { name: string }) => one.name)).toContain("pm2");
    } finally {
      await handle.db.update(users).set({ name: "pm2" }).where(eq(users.id, ids.pm2));
    }
  });

  it("finds by the start of a name, and no more than twenty", async () => {
    const subject = await onVersion({ isClientVisible: true });
    expect((await candidatesFor(subject, "internal", "pm", "PM")).map((one) => one.name)).toEqual(["pm", "pm2"]);
    expect(await candidatesFor(subject, "internal", "pm", "m2")).toEqual([]);
    const response = await post(subject, "internal", "pm", Array.from({ length: 21 }, (_, n) => `id-${n}`));
    expect(response.statusCode).toBe(400);
  });

  it("shows a client and a guest names alone, and nothing of an internal note", async () => {
    const subject = await onVersion({ isClientVisible: true });
    const { versionId } = subject.row as { versionId: string };
    const shared = await post(subject, "client", "pm", [ids.editor], "Ask @editor about this");
    const internal = await post(subject, "internal", "pm", [ids.editor], "Quietly, @editor");
    expect([shared.statusCode, internal.statusCode]).toEqual([201, 201]);
    expect(json(shared).comment.mentions).toEqual([{ userId: ids.editor, name: "editor" }]);

    const team = json(await as("pm", "GET", subject.list)).comments;
    expect(team.map((row: { mentions?: unknown }) => row.mentions)).toEqual([[{ userId: ids.editor, name: "editor" }], [{ userId: ids.editor, name: "editor" }]]);

    const client = await as("client", "GET", subject.list);
    expect(json(client).comments).toHaveLength(1);
    expect(json(client).comments[0].mentions).toEqual([{ name: "editor" }]);
    expect(client.body).not.toContain(ids.editor);
    expect(client.body).not.toContain("Quietly");

    const guest = new Browser();
    const link = await makeLink({ deliverableId: (await versionRow(versionId)).deliverableId, canComment: true });
    expect((await guest.enter(link.token, { name: "Greta", email: "greta@outside.test" })).statusCode).toBeLessThan(300);
    const seen = await guest.view(link.token);
    expect(seen.body).toContain("Ask @editor about this");
    expect(seen.body).not.toContain(ids.editor);
    expect(seen.body).not.toContain("Quietly");
  });

  it("keeps the words as written, holds ids and no names in the text, and gives no access", async () => {
    const subject = await onVersion({ isClientVisible: true });
    const response = await post(subject, "internal", "pm", [ids.editor], "@editor and @editor2 look");
    const [row] = await handle.db.select().from(comments).where(eq(comments.id, json(response).comment.id));
    expect(row!.plainText).toBe("@editor and @editor2 look");
    expect(row!.body).toEqual({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "mention", attrs: { userId: ids.editor } }, { type: "text", text: " and @editor2 look" }] }],
    });
  });
});

/** A guest who entered a link to this version's deliverable. */
async function guestOn(versionId: string) {
  const guest = new Browser();
  const link = await makeLink({ deliverableId: (await versionRow(versionId)).deliverableId, canComment: true });
  expect((await guest.enter(link.token, { name: "Greta", email: "greta@outside.test" })).statusCode).toBeLessThan(300);
  return () => guest.view(link.token);
}

describe("a mentioned person whose account is deleted", () => {
  it.each([
    ["a video version", () => onVersion({ isClientVisible: true })],
    ["a script version", () => onScriptVersion({})],
  ] as const)("leaves no id in what a client or a guest reads of %s", async (_name, make) => {
    const subject = await make();
    const userId = generateId();
    await handle.db.insert(users).values({ id: userId, name: "brief", email: `brief-${userId}@starship.test` });
    await handle.db.insert(workspaceMembers).values({ id: `m-${userId}`, workspaceId: "a", userId, role: "agency_owner" });
    const posted = await post(subject, "client", "pm", [userId], "Ask @brief about this");
    expect(posted.statusCode, posted.body).toBe(201);
    // The cascade takes the mention row; the node in the stored text stays.
    await handle.db.delete(users).where(eq(users.id, userId));
    expect(await mentionedOn(json(posted).comment.id)).toEqual([]);

    const client = await as("client", "GET", subject.list);
    expect(client.body).toContain("Ask @brief about this");
    expect(client.body).not.toContain(userId);
    expect(client.body).not.toContain("userId");
    const { versionId } = subject.row as { versionId?: string };
    if (versionId) {
      const seen = await (await guestOn(versionId))();
      expect(seen.body).toContain("Ask @brief about this");
      expect(seen.body).not.toContain(userId);
      expect(seen.body).not.toContain("userId");
    }
  });
});

describe("a client's list, and the versions they do not see", () => {
  const listedFor = async (subject: Subject) => (await candidatesFor(subject, "client", "client")).map((one) => nameOf(one.userId));

  it.each([
    ["hidden", { isClientVisible: false }],
    ["deleted", { deletedAt: new Date(), purgeAfter: new Date(Date.now() + 86_400_000) }],
    ["trashed", { processingStatus: "trashed" as const }],
  ])("does not name who wrote to them only on a %s video version", async (_name, set) => {
    const subject = await onVersion({ isClientVisible: true });
    const { versionId } = subject.row as { versionId: string };
    const sibling = generateId();
    const first = await versionRow(versionId);
    await handle.db.insert(versions).values({ id: sibling, workspaceId: "a", deliverableId: first.deliverableId, versionNumber: 2, originalKey: "a/two.mp4", uploadedBy: ids.editor, processingStatus: "ready", isClientVisible: true, ...set });
    await seed({ ...subject, row: { versionId: sibling } }, "client", "editor");

    expect(await listedFor(subject)).not.toContain("editor");
    const refused = await post(subject, "client", "client", [ids.editor]);
    expect([refused.statusCode, json(refused).code]).toEqual([422, "MENTION_NOT_VISIBLE"]);
  });

  it("does not name who wrote to them only on a hidden script version", async () => {
    const subject = await onScriptVersion({});
    const { scriptId } = subject.row as { scriptId: string };
    const sibling = await addVersion(scriptId, 2, { isClientVisible: false });
    await seed({ ...subject, row: { scriptId, scriptVersionId: sibling } }, "client", "editor");
    expect(await listedFor(subject)).not.toContain("editor");
  });
});

describe("a change of audience", () => {
  it("to the team takes the client's mentions away, and keeps the team's", async () => {
    const subject = await onVersion({ isClientVisible: true });
    const id = json(await post(subject, "client", "pm", [ids.client, ids.editor], "@client and @editor")).comment.id as string;
    const response = await as("pm", "PATCH", `/comments/${id}/audience`, { audience: "internal" });
    expect(response.statusCode, response.body).toBe(200);
    expect(await mentionedOn(id)).toEqual([ids.editor]);
    const [row] = await handle.db.select().from(comments).where(eq(comments.id, id));
    expect(JSON.stringify(row!.body)).not.toContain(ids.client);
  });

  it("to the client is refused while a mentioned person would not see it, and names them", async () => {
    const subject = await onVersion({ isClientVisible: true });
    const id = await seed(subject, "internal", "pm");
    await handle.db.insert(commentMentions).values({ workspaceId: "a", commentId: id, userId: ids.editor2 });
    const response = await as("pm", "PATCH", `/comments/${id}/audience`, { audience: "client" });
    expect([response.statusCode, json(response).code]).toEqual([422, "MENTION_NOT_VISIBLE"]);
    expect(json(response).message).toContain("editor2");
    expect((await handle.db.select().from(comments).where(inArray(comments.id, [id])))[0]!.audience).toBe("internal");
  });
});

describe("a mention of a client, while the version is hidden from them", () => {
  const race = async () => {
    const subject = await onVersion({ isClientVisible: true });
    const { versionId } = subject.row as { versionId: string };
    const { rowVersion } = await versionRow(versionId);
    return {
      subject,
      versionId,
      hide: () => as("pm", "PATCH", `${subject.candidates.replace("/mention-candidates", "")}/visibility`, { isClientVisible: false, expectedRowVersion: rowVersion }),
      say: () => post(subject, "client", "pm", [ids.client]),
    };
  };

  it("is refused when the hiding goes first", async () => {
    const { subject, versionId, hide, say } = await race();
    const [hidden, said] = await inOrder({ table: "versions", id: versionId }, hide, say);
    expect(hidden.statusCode, hidden.body).toBe(200);
    expect([said.statusCode, json(said).code]).toEqual([422, "MENTION_NOT_VISIBLE"]);
    expect(await written(subject)).toBe(0);
  });

  it("is written when it goes first", async () => {
    const { subject, versionId, hide, say } = await race();
    const [said, hidden] = await inOrder({ table: "versions", id: versionId }, say, hide);
    expect([said.statusCode, hidden.statusCode]).toEqual([201, 200]);
    expect(await written(subject)).toBe(1);
  });
});

describe("a client's mention, while what it is on is hidden from them", () => {
  it.each(["pm", "client"] as const)("finds no video when the hiding goes first, naming %s", async (who) => {
    const subject = await onVersion({ isClientVisible: true });
    const { versionId } = subject.row as { versionId: string };
    const { rowVersion } = await versionRow(versionId);
    const [hidden, said] = await inOrder(
      { table: "versions", id: versionId },
      () => as("pm", "PATCH", `/videos/versions/${versionId}/visibility`, { isClientVisible: false, expectedRowVersion: rowVersion }),
      () => post(subject, "client", "client", [ids[who]]),
    );
    expect(hidden.statusCode, hidden.body).toBe(200);
    expect([said.statusCode, json(said).code]).toEqual([404, "VIDEO_NOT_FOUND"]);
    expect(await written(subject)).toBe(0);
  });

  it.each([
    ["the version is deleted", "UPDATE versions SET deleted_at = now(), purge_after = now() + interval '1 day' WHERE id = $1"],
    ["its deliverable is archived", "UPDATE deliverables SET is_archived = true WHERE current_version_id = $1"],
  ])("finds no video when %s while they wait", async (_name, change) => {
    const subject = await onVersion({ isClientVisible: true });
    const { versionId } = subject.row as { versionId: string };
    const holder = await handle.pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM versions WHERE id = $1 FOR UPDATE", [versionId]);
      // Past the route's own check, and waiting for the row.
      const saying = Promise.resolve(post(subject, "client", "client", [ids.pm]));
      await waitForLockWaits(handle.pool, 1);
      // By the holder itself, so that it commits as the row is let go.
      await holder.query(change, [versionId]);
      await holder.query("COMMIT");
      const said = await saying;
      expect([said.statusCode, json(said).code]).toEqual([404, "VIDEO_NOT_FOUND"]);
      expect(await written(subject)).toBe(0);
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
  });

  it.each(["hide", "say"] as const)("holds for a script version when %s goes first", async (first) => {
    const subject = await onScriptVersion({});
    const { scriptId, scriptVersionId } = subject.row as { scriptId: string; scriptVersionId: string };
    const { rowVersion } = await scriptVersionRow(scriptVersionId);
    const hide = () => as("pm", "PATCH", `/script-versions/${scriptVersionId}/visibility`, { isClientVisible: false, expectedRowVersion: rowVersion });
    const say = () => post(subject, "client", "client", [ids.pm]);
    const [one, two] = await inOrder({ table: "scripts", id: scriptId }, first === "hide" ? hide : say, first === "hide" ? say : hide);
    const [hidden, said] = first === "hide" ? [one, two] : [two, one];
    expect(hidden.statusCode, hidden.body).toBe(200);
    expect(said.statusCode, said.body).toBe(first === "hide" ? 404 : 201);
    expect(await written(subject)).toBe(first === "hide" ? 0 : 1);
  });
});

describe("how much it asks the database", () => {
  it("lists candidates and comments with mentions in the same number of queries for one and for many", async () => {
    const subject = await onVersion({ isClientVisible: true });
    const read = async () => [
      await queriesOf(() => as("pm", "GET", subject.candidates)),
      await queriesOf(() => as("pm", "GET", subject.list)),
      await queriesOf(() => as("client", "GET", subject.list)),
    ];
    await post(subject, "client", "pm", [ids.editor], "@editor");
    await read();
    const one = await read();
    for (let n = 0; n < 49; n += 1) {
      const id = await seed(subject, "client", "pm");
      await handle.db.insert(commentMentions).values({ workspaceId: "a", commentId: id, userId: ids.editor });
    }
    expect(one.every((count) => count > 0)).toBe(true);
    expect(await read()).toEqual(one);
  });
});
