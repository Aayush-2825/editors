/**
 * Golden test (MASTER §2, "Frozen contracts"): the answers and cursors of the
 * lists (#67, #71), the review queue (#72), candidates and decisions (#73), chat
 * mentions (#75), and uploads (A7a), byte for byte as `main` gave them.
 *
 * `test/golden/contracts.json` was recorded by this same file on `main` at the
 * commit it names, and is never edited by hand. A change a plan allows is applied
 * to the recorded answer in `ALLOWED`, so that what is allowed can be read here.
 * To record: copy this file into a checkout of `main` and run it there with
 * GOLDEN_RECORD=<commit>.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  accounts, auditLogs, channels, clientProjectAccess, clients, comments, deliverables, editorLedgerEntries, eq, invitations,
  messages, notifications, payoutRequests, projectAccessRequests, projectFiles, projectFolders, projectMemberAssignments, projects,
  reviewDecisions, reviewRequestReviewers, reviewRequests, scripts, shareLinks, tasks, users, versions, workflowStatuses,
  workspaceInvoices, workspaceMembers, workspaces,
} from "@repo/db/testing";
import { createFakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyzeTestDatabase, app, handle, ownerPool, PASSWORD, startHarnessWith, stopHarness } from "../test/fixtures.js";

const FILE = new URL("../test/golden/contracts.json", import.meta.url);
const commit = process.env.GOLDEN_RECORD;
type Answers = Record<string, string>;
/** In the file each different answer to a read is written once, and the reads point to it. */
type Recorded = { commit: string; answers: string[]; reads: Record<string, number>; writes: Answers };
function load(): { reads: Answers; writes: Answers } {
  const { answers, reads, writes } = JSON.parse(readFileSync(FILE, "utf8")) as Recorded;
  return { reads: Object.fromEntries(Object.entries(reads).map(([key, at]) => [key, answers[at]!])), writes };
}
const golden = commit ? { reads: {} as Answers, writes: {} as Answers } : load();

const PEOPLE = {
  owner: "agency_owner", pm: "project_manager", editor: "editor", tasked: "editor", client: "client_reviewer",
} as const;
type Who = keyof typeof PEOPLE | "guest";
const WHO = Object.keys(PEOPLE) as (keyof typeof PEOPLE)[];
const cookies = { guest: "" } as Record<Who, string>;
const HEADERS = { origin: "http://localhost:3000", "x-workspace-slug": "studio-g" };

const KINDS = ["user", "member", "client", "project", "status", "task", "video", "version", "request", "seat", "comment", "file", "link", "row"] as const;
const id = (kind: (typeof KINDS)[number], n: number) =>
  `00000000-0000-4000-9${String(KINDS.indexOf(kind)).padStart(3, "0")}-${String(n).padStart(12, "0")}`;
const user = (who: keyof typeof PEOPLE) => id("user", WHO.indexOf(who));
const member = (who: keyof typeof PEOPLE) => id("member", WHO.indexOf(who));
const range = (count: number) => Array.from({ length: count }, (_, n) => n);
const [W, storage] = ["g", createFakeStorage()];
const LATER = new Date("2099-01-01T00:00:00.000Z");
const VIDEOS = 24;
const current = (video: number) => id("version", video < 4 ? video + VIDEOS : video);
const due = (n: number) => (n % 4 === 3 ? null : new Date(Date.UTC(2026, 5, 1 + (n % 3), 10)));

/** Only what `main` can hold: no container, raw folder, assignment or planned video. */
async function seed() {
  const { db } = handle;
  const [hash] = await db.select({ password: accounts.password }).from(accounts).limit(1);
  await db.insert(workspaces).values({ id: W, name: "Golden", slug: "studio-g" });
  await db.insert(users).values(WHO.map((who) => ({ id: user(who), name: `Person ${who}`, email: `${who}@golden.test`, emailVerified: true })));
  await db.insert(accounts).values(WHO.map((who) => ({ id: `account-${who}`, accountId: user(who), providerId: "credential", userId: user(who), password: hash!.password })));
  await db.insert(clients).values(range(4).map((n) => ({ id: id("client", n), workspaceId: W, name: `Client ${n}`, contactEmail: `c${n}@golden.test` })));
  await db.insert(workspaceMembers).values(
    WHO.map((who) => ({ id: member(who), workspaceId: W, userId: user(who), role: PEOPLE[who], clientId: who === "client" ? id("client", 0) : null })),
  );
  await db.insert(projects).values(
    range(7).map((n) => ({
      id: id("project", n), workspaceId: W, clientId: n % 3 === 2 ? null : id("client", n % 3), name: `Film ${n}`, description: n % 2 ? `About ${n}` : null, dueAt: due(n), createdById: user("pm"),
    })),
  );
  await db.insert(projectMemberAssignments).values(range(5).map((n) => ({ id: id("row", n), workspaceId: W, projectId: id("project", n), memberId: member("editor"), assignedById: user("pm") })));
  await db.insert(clientProjectAccess).values([0, 3].map((n) => ({ id: id("row", n), workspaceId: W, clientId: id("client", 0), memberId: member("client"), projectId: id("project", n) })));
  const categories = ["backlog", "in_progress", "in_review", "changes_requested", "approved", "delivered"] as const;
  await db.insert(workflowStatuses).values(categories.map((systemCategory, n) => ({ id: id("status", n), workspaceId: W, label: systemCategory, systemCategory, position: n, isDefault: n === 0 })));
  await db.insert(tasks).values(
    range(12).map((n) => ({
      id: id("task", n), workspaceId: W, projectId: id("project", n < 9 ? 0 : n - 8), statusId: id("status", n % 4), assigneeId: n < 9 ? [user("editor"), null][n % 2] : user("tasked"),
      createdById: user("pm"), title: `Cut ${n}`, dueAt: due(n), position: `a${n % 10}${n > 9 ? "V" : ""}`,
    })),
  );
  const states = ["draft", "in_review", "changes_requested", "internal_approved", "approved", "approved"] as const;
  await db.insert(deliverables).values(
    range(VIDEOS).map((n) => ({
      id: id("video", n), workspaceId: W, projectId: id("project", n < 18 ? 0 : 3), taskId: n < 18 && n % 2 === 0 ? id("task", n / 2) : null, name: `Cut film ${n}`,
      folderName: [null, "Teasers", "Reels"][n % 3], createdById: user("editor"), payableEditorId: user("editor"), status: states[n % 6], isArchived: n === 12,
      deliveredAt: n % 6 === 5 ? new Date("2026-05-20T00:00:00Z") : null,
    })),
  );
  await db.insert(versions).values(
    // The first four have a second version.
    range(VIDEOS + 4).map((n) => ({
      id: id("version", n), workspaceId: W, deliverableId: id("video", n % VIDEOS), versionNumber: n < VIDEOS ? 1 : 2, originalKey: `workspaces/g/uploads/${id("version", n)}/original`,
      originalFileName: `cut-${n}.mp4`, posterKey: `workspaces/g/derived/${id("version", n)}/p1/poster.jpg`, hlsMasterKey: `workspaces/g/derived/${id("version", n)}/p1/master.m3u8`,
      sizeBytes: 1000 + n, fpsNum: 24, fpsDen: 1, durationFrames: 240, width: 1920, height: 1080, processingStatus: "ready" as const, reviewStatus: states[(n % VIDEOS) % 6],
      isClientVisible: n % 2 === 0, clientDownloadEnabled: n % 4 === 0, uploadedBy: user("editor"),
    })),
  );
  for (const n of range(VIDEOS)) await db.update(deliverables).set({ currentVersionId: current(n) }).where(eq(deliverables.id, id("video", n)));
  // The videos whose state is "in review" have an open request each.
  await db.insert(reviewRequests).values(
    [1, 7, 13, 19].map((n) => ({
      id: id("request", n), workspaceId: W, projectId: id("project", n < 18 ? 0 : 3), deliverableId: id("video", n), versionId: current(n), stage: n % 4 === 1 ? ("internal" as const) : ("client" as const),
      rule: "all" as const, statusBefore: n % 4 === 1 ? ("draft" as const) : ("internal_approved" as const), requestedBy: user("editor"), message: "Please look", dueAt: n === 13 ? null : due(1),
    })),
  );
  await db.insert(reviewRequestReviewers).values(
    ([[1, "pm", "pending"], [1, "owner", "approved"], [7, "client", "pending"], [13, "pm", "pending"], [19, "client", "pending"]] as const).map(([n, who, state], at) => ({ id: id("seat", at), workspaceId: W, requestId: id("request", n), userId: user(who), state })),
  );
  await db.insert(reviewDecisions).values({ id: id("row", 0), workspaceId: W, requestId: id("request", 1), reviewerId: id("seat", 1), decision: "approve", decidedByKind: "member", decidedById: user("owner") });
  await db.insert(comments).values(
    range(8).map((n) => ({
      id: id("comment", n), workspaceId: W, versionId: current(0), parentId: n === 5 ? id("comment", 0) : null, authorUserId: user(n % 2 ? "editor" : "pm"), frame: n * 24,
      body: { type: "doc", content: [] }, plainText: `Note ${n}`, audience: n % 4 === 1 ? ("internal" as const) : ("client" as const), resolvedAt: n === 2 ? new Date("2026-05-21T00:00:00Z") : null,
    })),
  );
  await db.insert(projectFolders).values(["Reels", "Teasers"].map((name, n) => ({ id: id("row", n), workspaceId: W, projectId: id("project", 0), name })));
  await db.insert(projectFiles).values(
    range(7).map((n) => ({
      id: id("file", n), workspaceId: W, projectId: id("project", 0), taskId: n % 3 === 1 ? id("task", 3) : null, name: `clip-${n}.mov`, kind: n % 2 ? ("raw" as const) : ("reference" as const),
      mimeType: "video/quicktime", sizeBytes: 10 + n, objectKey: `workspaces/g/uploads/${id("file", n)}/original`, uploadedBy: user("editor"),
    })),
  );
  const link = (n: number, scope: object) => ({
    id: id("link", n), workspaceId: W, tokenHash: createHash("sha256").update(`golden-${n}`).digest("hex"), mode: "review" as const, label: `Link ${n}`, canDownload: true, createdById: user("pm"), ...scope,
  });
  await db.insert(shareLinks).values([
    link(0, { scopeType: "project", projectId: id("project", 0) }),
    link(1, { scopeType: "folder", projectId: id("project", 0), folderName: "Reels" }),
    link(2, { scopeType: "deliverable", deliverableId: id("video", 0) }),
    link(3, { scopeType: "folder", projectId: id("project", 0), folderName: "Teasers" }),
    link(4, { scopeType: "project", projectId: id("project", 0), canDownload: false }),
  ] as (typeof shareLinks.$inferInsert)[]);
  await db.insert(projectAccessRequests).values(range(4).map((n) => ({ id: id("row", n), workspaceId: W, projectId: id("project", 3 + n), userId: user("tasked"), message: `Let me in ${n}` })));
  await db.insert(invitations).values(range(5).map((n) => ({ id: id("row", n), workspaceId: W, email: `new${n}@golden.test`, role: "editor" as const, inviterId: user("owner"), expiresAt: LATER })));
  await db.insert(workspaceInvoices).values(range(5).map((n) => ({ id: id("row", n), workspaceId: W, amountCents: 100 * (n + 1), dueAt: LATER })));
  await db.insert(editorLedgerEntries).values(range(5).map((n) => ({ id: id("row", n), workspaceId: W, editorUserId: user("editor"), entryType: "tip" as const, amountCents: 100 + n, note: `Tip ${n}` })));
  await db.insert(payoutRequests).values(range(4).map((n) => ({ id: id("row", n), workspaceId: W, editorUserId: user("editor"), amountCents: 10 + n, payoutMethod: "bank_transfer", payoutDetails: "Account", status: "rejected" as const })));
  await db.insert(scripts).values(range(4).map((n) => ({ id: id("row", n), workspaceId: W, projectId: n % 2 ? id("project", 0) : null, title: `Script ${n}`, plainText: `Line ${n}`, createdByUserId: user("pm") })));
  await db.insert(channels).values(range(2).map((n) => ({ id: id("row", n), workspaceId: W, kind: n ? ("project" as const) : ("workspace" as const), name: `room-${n}`, projectId: n ? id("project", 0) : null })));
  await db.insert(messages).values(range(5).map((n) => ({ id: id("row", n), workspaceId: W, channelId: id("row", 0), authorUserId: user(n % 2 ? "editor" : "pm"), body: `Hello ${n}` })));
  await db.insert(notifications).values(range(3).map((n) => ({ id: id("row", n), workspaceId: W, userId: user("editor"), type: "task_assigned" as const, title: `Task ${n}`, body: "Yours" })));
  await db.insert(auditLogs).values(range(3).map((n) => ({ id: id("row", n), workspaceId: W, actorUserId: user("pm"), action: "project.created", targetType: "project", targetId: id("project", n), metadata: { n } })));

  // Fixed times, three rows to each microsecond, so that pages end inside a tie.
  const { rows } = await ownerPool().query<{ t: string; c: string }>(
    `SELECT c.table_name AS t, c.column_name AS c FROM information_schema.columns c
       JOIN information_schema.columns w ON w.table_schema = c.table_schema AND w.table_name = c.table_name AND w.column_name = 'workspace_id'
       JOIN information_schema.columns i ON i.table_schema = c.table_schema AND i.table_name = c.table_name AND i.column_name = 'id'
      WHERE c.table_schema = 'public' AND c.column_name IN ('created_at', 'updated_at')`,
  );
  for (const { t, c } of [...rows, { t: "users", c: "created_at" }]) {
    const own = t === "users" ? "id LIKE '00000000-0000-4000-9%'" : "workspace_id = 'g'";
    await ownerPool().query(
      `UPDATE "${t}" x SET "${c}" = timestamptz '2026-05-01 10:00:00+00' + (r.n / 3) * interval '1 microsecond'
         FROM (SELECT id, row_number() OVER (ORDER BY id) AS n FROM "${t}" WHERE ${own}) r WHERE r.id = x.id`,
    );
  }
  await ownerPool().query("UPDATE workspaces SET created_at = '2026-05-01', updated_at = '2026-05-01' WHERE id = 'g'");
  const { rows: moments } = await ownerPool().query<{ id: string; at: string }>(
    "SELECT id, updated_at::text AS at FROM projects UNION ALL SELECT id, updated_at::text FROM tasks UNION ALL SELECT id, updated_at::text FROM deliverables",
  );
  for (const { id, at } of moments) changedAt.set(id, at);
}

beforeAll(async () => {
  await startHarnessWith(undefined, storage, undefined, { rateLimitMax: 100_000 });
  await seed();
  await analyzeTestDatabase();
  for (const who of WHO) {
    const response = await app.inject({ method: "POST", url: "/api/auth/sign-in/email", headers: HEADERS, payload: { email: `${who}@golden.test`, password: PASSWORD } });
    expect(response.statusCode, response.body).toBe(200);
    cookies[who] = [response.headers["set-cookie"] ?? []].flat().map((entry) => entry.split(";")[0]).join("; ");
  }
}, 60_000);
afterAll(async () => {
  await stopHarness();
  if (!commit) return;
  mkdirSync(new URL(".", FILE), { recursive: true });
  // In one order, whichever request was answered first.
  const sorted = Object.entries(golden.reads).sort(([a], [b]) => (a < b ? -1 : 1));
  const answers = [...new Set(sorted.map(([, answer]) => answer))];
  const reads = Object.fromEntries(sorted.map(([key, answer]) => [key, answers.indexOf(answer)]));
  writeFileSync(FILE, `${JSON.stringify({ commit, answers, reads, writes: golden.writes } satisfies Recorded, null, 1)}\n`);
});

const call = (who: Who, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, payload?: object) =>
  app.inject({
    method,
    url: `/api/v1${url.startsWith("/share/") ? "" : "/workspace"}${url}`,
    headers: { ...HEADERS, cookie: cookies[who], ...(method === "POST" ? { "idempotency-key": randomUUID() } : {}) },
    ...(payload ? { payload } : {}),
  });

const P = `/projects/${id("project", 0)}`;
const V = `/videos/versions/${current(0)}`;
/** Read three rows at a time to the end, the next page asked for with the recorded cursor. */
const LISTS: [url: string, cursor?: string, next?: string][] = [
  // #67
  ["/projects"], [`${P}/videos`], [`${P}/videos?folderName=Reels`], [`${P}/videos?unfiled=true`], [`${P}/videos?archived=true`], ["/tasks"], [`/tasks?projectId=${id("project", 0)}`], ["/access-requests"],
  // #71
  ["/members"], ["/invitations"], ["/clients"], [`${P}/members`], [`${P}/files`], [`/share-links?projectId=${id("project", 0)}`], ["/billing/invoices"], ["/portal"], [`${V}/comments`],
  ["/payouts/summary", "ledgerCursor", "ledgerNextCursor"], ["/payouts/summary", "requestsCursor", "requestsNextCursor"], [`${P}/folders/download`],
  // #72
  ...["needs_review", "revisions", "ready_for_client", "approved", "delivered"].map((view): [string] => [`/review-queue?view=${view}`]), ["/review-queue?view=needs_review&reviewer=me"], [`/review-queue?view=revisions&assigneeId=none`],
];
/** What stands next to them, in files this branch touched. */
const SINGLES = [
  P, `${P}/folders`, "/tasks/export.csv", "/scripts", `/scripts/${id("row", 1)}`, "/search?q=cut", V, "/channels", `/channels/${id("row", 0)}/messages`, "/current", "/workflow-statuses", "/notifications", "/activity", "/audit-logs",
  // #73
  `${V}/reviewer-candidates?stage=internal`, `/videos/versions/${current(3)}/reviewer-candidates?stage=client`,
  `${P}/files/${id("file", 1)}/download`,
];

/** Archived work: nothing is asked of it, and nobody outside finds it (B6-PLAN Q4, B6h). */
const ARCHIVED = id("video", 12);
type Rights = { actions: string[]; denied?: Record<string, string> };
type Assets = { assets: { id: string; versions: { _perm: Rights }[] }[] };
/** On its versions, for the studio: a review may no longer be asked for. */
const notAsked = (recorded: string): string => {
  const body = JSON.parse(recorded.slice(4)) as Assets;
  const moved = "request_review_internal";
  for (const version of body.assets.find((row) => row.id === ARCHIVED)?.versions ?? []) {
    if (!version._perm.actions.includes(moved)) continue;
    const { actions, denied, ...rest } = version._perm;
    version._perm = { actions: actions.filter((action) => action !== moved), denied: { [moved]: "state", ...denied }, ...rest };
  }
  return `200 ${JSON.stringify(body)}`;
};

type Members = { members: { email?: string }[] };
/** The changes of an answer `main` already gives: the above, and an address goes to whoever may see the team (MASTER §2, FH §15). */
/** The audit lists left rows of one moment in any order; their cursor needs one (the id's). */
const auditOrder = (answer: string): string => {
  const [[key, rows]] = Object.entries(JSON.parse(answer.slice(4)) as Record<string, { id: string; createdAt: string }[]>) as [[string, { id: string; createdAt: string }[]]];
  const byText = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0);
  expect(rows.map((row) => row.createdAt)).toEqual(rows.map((row) => row.createdAt).sort(byText));
  return `200 ${JSON.stringify({ [key]: [...rows].sort((a, b) => byText(a.createdAt, b.createdAt) || byText(a.id, b.id)) })}`;
};
const ALLOWED = (who: Who, url: string, recorded: string): string => {
  if (url.startsWith(`${P}/videos`) && recorded.startsWith("200 ")) return notAsked(recorded);
  if (AUDIT_LISTS.includes(url) && recorded.startsWith("200 ")) return auditOrder(recorded.replace(/"metadata":\{"n":\d+\}/g, '"metadata":{}'));
  if (!url.startsWith(`${P}/members`) || who === "owner" || who === "pm" || !recorded.startsWith("200 ")) return recorded;
  const body = JSON.parse(recorded.slice(4)) as Members;
  expect(body.members.every((row) => typeof row.email === "string")).toBe(true);
  return `200 ${JSON.stringify({ ...body, members: body.members.map((row) => ({ ...row, email: undefined })) })}`;
};

/** The registry's fields, which B6-PLAN §5.4 adds to the links' own; all of those stay as they were. */
const REGISTRY = ["label", "target", "status", "createdBy", "lastOpenedAt", "guestCount", "undeliveredCount"];
/** Always the last three of the share page (P3-A1): what the link offers its visitor, and whether the workspace takes changes. */
const VISITOR = /,"canComment":(true|false),"canDecide":false,"workspaceStatus":"active"\}$/;
/** On each invoice (B7-PLAN §2, P3-A1); none of the recorded ones is paid or extended. */
const INVOICE = /("dueAt":"[^"]*"),"graceUntil":null(,"paidAt":null),"paymentMethod":null/g;
/** Last on each invoice (P7-A2): what it is for and its number; the recorded ones have neither period nor number. */
const INVOICE_PERIOD = /,"kind":"plan","periodStart":null,"periodEnd":null,"number":null(?=\})/g;
/** After those: whether it waits for a provider's message; no recorded one does. */
const INVOICE_CONFIRMING = /,"isConfirming":false(?=\})/g;
/**
 * On each audit entry (B8, P3-A1): who, what and the change, and a cursor on the list. What an
 * entry's metadata may show is named in `audit-view.ts`; the recorded rows hold only a number of
 * the seed's own, which is not.
 */
const AUDIT_LISTS = ["/activity", "/audit-logs"];
const withoutAuditView = (answer: string): string => {
  const { nextCursor, ...body } = JSON.parse(answer.slice(4)) as Record<string, unknown>;
  const [[key, rows]] = Object.entries(body) as [[string, Record<string, unknown>[]]];
  if (key === "activity") expect(nextCursor).toBeUndefined();
  else expect(nextCursor === null || typeof nextCursor === "string").toBe(true);
  const entries = rows.map(({ actor, target, change, ...entry }) => {
    expect(actor).toMatchObject({ kind: "member", id: entry.actorUserId, name: expect.any(String) });
    expect(target).toMatchObject({ type: entry.targetType, id: entry.targetId });
    expect(change).toBeNull();
    return entry;
  });
  return `200 ${JSON.stringify({ [key]: entries })}`;
};
/** On each script (P4-A): what is planned with it, whether it is archived, its number for a change, and what the caller may do. */
const SCRIPT = ["productionStatus", "hook", "targetPlatform", "targetDurationSeconds", "archivedAt", "rowVersion"];
const withoutScriptFields = (answer: string): string => {
  const body = JSON.parse(answer.slice(4)) as { scripts?: object[]; script?: object };
  const plain = (row: object, added: string[]) => {
    expect(Object.keys(row).slice(-added.length)).toEqual(added);
    return Object.fromEntries(Object.entries(row).filter(([key]) => !added.includes(key)));
  };
  return `200 ${JSON.stringify({
    ...body,
    ...(body.scripts ? { scripts: body.scripts.map((row) => plain(row, SCRIPT)) } : {}),
    ...(body.script ? { script: plain(body.script, [...SCRIPT, "_perm"]) } : {}),
  })}`;
};
/** Last on a review request: what it is about (STORYBOARDS-PLAN §5.1); a video's says again what `versionId` says. */
const SUBJECT = /(?<="reviewRequest":\{[^\n]*"versionId":"([^"]+)"[^\n]*"rowVersion":\d+),"subject":\{"kind":"version","id":"\1","containerId":"[^"]+","title":"Cut film \d+"\}(?=\})/;
/** On each chat channel and message (P6-A). */
const CHANNEL = ["lastSeq", "lastReadSeq", "_perm"];
const withoutChatFields = (url: string, answer: string): string => {
  const body = JSON.parse(answer.slice(4)) as Record<string, object[]>;
  const [key, added] = url.includes("/messages") ? (["messages", ["seq"]] as const) : (["channels", CHANNEL] as const);
  const rows = body[key]!.map((row) => {
    expect(Object.keys(row).slice(-added.length)).toEqual(added);
    return Object.fromEntries(Object.entries(row).filter(([name]) => !(added as readonly string[]).includes(name)));
  });
  return `200 ${JSON.stringify({ ...body, [key]: rows })}`;
};
/** A sent message's place in its channel, last on the answer (P6-A). */
const SEQ = /,"seq":\d+(?=\}\}$)/;
const withoutAdditions = (url: string, answer: string): string => {
  if (url.startsWith("/channels") && answer.startsWith("200 ")) return withoutChatFields(url, answer);
  if (url.startsWith("/scripts") && answer.startsWith("200 ")) return withoutScriptFields(answer);
  if (AUDIT_LISTS.includes(url) && answer.startsWith("200 ")) return withoutAuditView(answer);
  if (url.startsWith("/share/") && answer.startsWith("200 ")) {
    expect(answer).toMatch(VISITOR);
    return answer.replace(VISITOR, "}");
  }
  if (url.startsWith("/billing/invoices") && answer.startsWith("200 ")) return answer.replace(INVOICE, "$1$2").replace(INVOICE_CONFIRMING, "").replace(INVOICE_PERIOD, "");
  if (!url.startsWith("/share-links") || !answer.startsWith("200 ")) return answer;
  const body = JSON.parse(answer.slice(4)) as { shareLinks: object[] };
  const shareLinks = body.shareLinks.map((row) => {
    expect(Object.keys(row)).toEqual(expect.arrayContaining(REGISTRY));
    return Object.fromEntries(Object.entries(row).filter(([key]) => !REGISTRY.includes(key)));
  });
  return `200 ${JSON.stringify({ ...body, shareLinks })}`;
};

/** `updated_at` of the rows a search can find, as text: a `Date` would drop the microseconds. */
const changedAt = new Map<string, string>();
/** The default of `searchQuerySchema`. */
const SEARCH_LIMIT = 20;
/**
 * Search orders by `updatedAt` alone, so rows of one moment come in any order. Each such run is
 * put in id order, on both sides; rows of different moments stay as they came. Where a list is
 * full, which rows of its last moment made the limit is arbitrary too, so those are compared by
 * moment and number alone.
 */
function anyTieOrder(url: string, answer: string): string {
  if (url !== "/search?q=cut" || !answer.startsWith("200 ")) return answer;
  const body = JSON.parse(answer.slice(4)) as Record<string, { id: string }[]>;
  for (const kind of ["projects", "tasks", "videos"]) {
    const sorted: { id: string }[] = [];
    const run: { id: string }[] = [];
    const flush = () => sorted.push(...run.splice(0).sort((a, b) => (a.id < b.id ? -1 : 1)));
    for (const row of body[kind] ?? []) {
      expect(changedAt.has(row.id), row.id).toBe(true);
      if (run.length > 0 && changedAt.get(run[0]!.id) !== changedAt.get(row.id)) flush();
      run.push(row);
    }
    flush();
    if (sorted.length === SEARCH_LIMIT) {
      const last = changedAt.get(sorted.at(-1)!.id)!;
      for (let at = 0; at < sorted.length; at++) if (changedAt.get(sorted[at]!.id) === last) sorted[at] = { id: `one of ${last}` };
    }
    if (body[kind]) body[kind] = sorted;
  }
  return `200 ${JSON.stringify(body)}`;
}

async function read(who: Who, url: string): Promise<string> {
  const response = await call(who, "GET", url);
  const key = `${who} ${url}`;
  const answer = `${response.statusCode} ${response.body}`;
  if (commit) golden.reads[key] = answer;
  else {
    expect(Object.hasOwn(golden.reads, key), `recorded: ${key}`).toBe(true);
    expect(anyTieOrder(url, withoutAdditions(url, answer)), key).toBe(anyTieOrder(url, ALLOWED(who, url, golden.reads[key]!)));
  }
  return golden.reads[key]!;
}

type Page = Record<string, unknown>;
const isRow = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const ofArchived = (row: unknown) =>
  isRow(row) && (row.id === ARCHIVED || row.deliverableId === ARCHIVED || row.assetId === ARCHIVED || row.versionId === current(12));
/** The pages of a list as one, each row once. The versions of a page follow its videos, so theirs is no order of the list. */
function whole(pages: Page[]): Page {
  const all: Page = {};
  for (const page of pages) {
    for (const [key, value] of Object.entries(page)) {
      if (!Array.isArray(value)) all[key] ??= value;
      else {
        const rows = (all[key] ??= []) as unknown[];
        const known = new Set(rows.map((row) => JSON.stringify(row)));
        rows.push(...value.filter((row) => !known.has(JSON.stringify(row))));
      }
    }
  }
  if (Array.isArray(all.versions)) (all.versions as { id: string }[]).sort((a, b) => (a.id < b.id ? -1 : 1));
  return all;
}
/** What was recorded, without the archived video. */
function onTheTable(recorded: Page): Page {
  const kept = Object.entries(recorded).map(([key, value]) => {
    if (Array.isArray(value)) return [key, value.filter((row) => !ofArchived(row))];
    return [key, key === "folderCounts" ? { ...(value as object), archived: 0 } : value];
  });
  return Object.fromEntries(kept) as Page;
}
/** Pages of a list of a client or a guest that held it, 0 for another list. Its place is taken by the next row, so whole lists are compared and not pages. */
async function sameButArchived(who: Who, url: string, cursor: string, next: string): Promise<number> {
  const pagesOf = async (answerTo: (url: string) => Promise<string> | string) => {
    const pages: Page[] = [];
    let at: string | null = null;
    do {
      const answer = await answerTo(`${url}${url.includes("?") ? "&" : "?"}limit=3${at === null ? "" : `&${cursor}=${encodeURIComponent(at)}`}`);
      if (!answer.startsWith("200 {")) return [];
      const { [next]: following, ...page } = JSON.parse(answer.slice(4)) as Page;
      pages.push(page);
      at = (following as string | null | undefined) ?? null;
    } while (at !== null && pages.length < 50);
    return pages;
  };
  const recorded = await pagesOf((page) => golden.reads[`${who} ${page}`]!);
  if (!JSON.stringify(recorded).includes(ARCHIVED) && !JSON.stringify(recorded).includes('"archived":1')) return 0;
  const now = await pagesOf(async (page) => call(who, "GET", page).then((response) => withoutAdditions(page, `${response.statusCode} ${response.body}`)));
  expect(JSON.stringify(now), `${who} ${url}`).not.toContain(ARCHIVED);
  expect(JSON.stringify(whole(now)), `${who} ${url}`).toBe(JSON.stringify(onTheTable(whole(recorded))));
  return now.length;
}
const withoutArchived: string[] = [];

const compared: string[] = [];
async function readList(who: Who, url: string, cursor = "cursor", next = "nextCursor"): Promise<number> {
  let at: string | null = null;
  let pages = 0;
  const held = !commit && (who === "client" || who === "guest") ? await sameButArchived(who, url, cursor, next) : 0;
  if (held > 0) {
    withoutArchived.push(`${who} ${url}`);
    return held;
  }
  do {
    const query = `${url.includes("?") ? "&" : "?"}limit=3${at === null ? "" : `&${cursor}=${encodeURIComponent(at)}`}`;
    const recorded = await read(who, `${url}${query}`);
    compared.push(`${who} ${url}${query}`);
    pages += 1;
    at = recorded.startsWith("200 {") ? ((JSON.parse(recorded.slice(4)) as Record<string, string | null | undefined>)[next] ?? null) : null;
  } while (at !== null && pages < 50);
  return pages;
}

describe("the frozen reads", () => {
  it.each(LISTS)("%s (%s), page by page with recorded cursors", async (url, cursor, next) => {
    const pages = await Promise.all(WHO.map((who) => readList(who, url, cursor, next)));
    // Someone needs a second page, or the list has no cursor to test; these are short.
    if (!/reviewer=me|assigneeId|archived|download/.test(url)) expect(Math.max(...pages), url).toBeGreaterThan(1);
  });

  // A client's download is written down now (F8); the log is compared as it was recorded, without it.
  it("the client's folder download left its audit rows", async () => {
    const { rowCount } = await ownerPool().query("DELETE FROM audit_logs WHERE action = 'asset.download_authorized'");
    if (!commit) expect(rowCount).toBeGreaterThan(0);
  });

  it.each(SINGLES)("%s", async (url) => {
    for (const who of WHO) {
      const held = !commit && who === "client" && golden.reads[`${who} ${url}`]!.includes(ARCHIVED);
      if (!held) await read(who, url);
      else {
        const [answer, recorded] = [(await call(who, "GET", url)).body, golden.reads[`${who} ${url}`]!.slice(4)];
        expect(anyTieOrder(url, `200 ${answer}`), `${who} ${url}`).toBe(anyTieOrder(url, `200 ${JSON.stringify(onTheTable(JSON.parse(recorded) as Page))}`));
        withoutArchived.push(`${who} ${url}`);
      }
    }
  });

  it("the share page, by link and by page", async () => {
    for (const n of range(3)) expect(await readList("guest", `/share/golden-${n}`)).toBeGreaterThan(0);
  });

  it("a client and a guest no longer find the archived video in the lists that held it", () => {
    expect([...withoutArchived].sort()).toMatchInlineSnapshot(`
      [
        "client /portal",
        "client /projects/00000000-0000-4000-9003-000000000000/folders/download",
        "client /projects/00000000-0000-4000-9003-000000000000/videos",
        "client /projects/00000000-0000-4000-9003-000000000000/videos?archived=true",
        "client /projects/00000000-0000-4000-9003-000000000000/videos?folderName=Reels",
        "client /projects/00000000-0000-4000-9003-000000000000/videos?unfiled=true",
        "client /search?q=cut",
        "guest /share/golden-0",
      ]
    `);
  });

  it("were recorded for every role, with cursors", () => {
    const keys = Object.keys(golden.reads);
    expect(compared.filter((key) => golden.reads[key]!.startsWith("200 ")).length).toBeGreaterThan(100);
    expect(keys.filter((key) => key.includes("ursor=")).length).toBeGreaterThan(40);
    for (const who of [...WHO, "guest"]) expect(keys.some((key) => key.startsWith(`${who} `) && golden.reads[key]!.startsWith("200 ")), who).toBe(true);
  });
});

describe("the frozen writes", () => {
  /** New ids by order of appearance and the times of this run; everything else as it is. */
  const names = new Map<string, string>();
  const steady = (text: string) =>
    text
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (found) => {
        if (found.startsWith("00000000-")) return found;
        if (!names.has(found)) names.set(found, `<id ${names.size}>`);
        return names.get(found)!;
      })
      .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, (found) => (Math.abs(Date.parse(found) - Date.now()) < 3 * 86_400_000 ? "<now>" : found));

  async function write(name: string, who: Who, method: "GET" | "POST" | "PATCH" | "PUT", url: string, payload?: object) {
    const response = await call(who, method, url, payload);
    const answer = steady(`${response.statusCode} ${response.body}`);
    if (commit) golden.writes[name] = answer;
    else expect(answer.replace(SUBJECT, "").replace(SEQ, ""), name).toBe(golden.writes[name]);
    return response;
  }

  it("uploads (A7a): start, sign, finish, read again and cancel, without a folder named", async () => {
    const start = async (name: string, body: object) => {
      const response = await write(`${name}: start`, "editor", "POST", "/uploads", { projectId: id("project", 0), size: 1000, mime: "video/mp4", ...body });
      return response.json() as { id: string; objectKey: string; contentType: string };
    };
    const kinds: [string, object][] = [
      ["file", { intent: "project_file", fileName: "clip.mov", projectFileKind: "raw" }],
      ["document", { intent: "project_file", fileName: "brief.pdf" }],
      ["video", { intent: "new_deliverable", fileName: "new.mp4", newDeliverableName: "A new one" }],
      ["version", { intent: "new_version", fileName: "again.mp4", targetDeliverableId: id("video", 0) }],
    ];
    for (const [name, body] of kinds) {
      const upload = await start(name, body);
      await write(`${name}: sign`, "editor", "POST", `/uploads/${upload.id}/sign`, { method: "POST", key: upload.objectKey });
      const uploadId = storage.startMultipart(upload.objectKey, `mpu-${name}`);
      await write(`${name}: started`, "editor", "POST", `/uploads/${upload.id}/started`, { uploadId });
      await write(`${name}: too early`, "editor", "POST", `/uploads/${upload.id}/complete`, {});
      storage.finalize(upload.objectKey, { contentLength: 1000, contentType: upload.contentType });
      await write(`${name}: finish`, "editor", "POST", `/uploads/${upload.id}/complete`, {});
      await write(`${name}: finish again`, "editor", "POST", `/uploads/${upload.id}/complete`, {});
      await write(`${name}: read`, "editor", "GET", `/uploads/${upload.id}`);
    }
    // P3-A2: the edited video upload makes its task (FH §15, a named change). It is taken off the
    // table again, so the writes below meet the board they were recorded on.
    const made = await ownerPool().query<{ id: string }>("SELECT id FROM tasks WHERE upload_session_id IS NOT NULL");
    if (!commit) expect(made.rowCount).toBe(1);
    for (const task of made.rows) {
      await ownerPool().query("UPDATE deliverables SET task_id = NULL WHERE task_id = $1", [task.id]);
      await ownerPool().query("DELETE FROM tasks WHERE id = $1", [task.id]);
    }
    const dropped = await start("cancelled", kinds[0]![1]);
    await write("cancelled: cancel", "editor", "POST", `/uploads/${dropped.id}/abort`);
    await write("cancelled: read", "editor", "GET", `/uploads/${dropped.id}`);
    await write("refused: by a client", "client", "POST", "/uploads", { projectId: id("project", 0), size: 1, ...kinds[0]![1] });
    await write("refused: a task alone", "tasked", "POST", "/uploads", { projectId: id("project", 0), size: 1, ...kinds[0]![1] });
  });

  it("projects: create, change, convert a script, without a container named", async () => {
    await write("project: create", "pm", "POST", "/projects", { name: "New film", clientId: id("client", 1) });
    await write("project: create for nobody", "pm", "POST", "/projects", { name: "Own film" });
    await write("project: rename", "pm", "PATCH", `/projects/${id("project", 1)}`, { name: "Renamed" });
    await write("project: another client", "pm", "PATCH", `/projects/${id("project", 1)}`, { clientId: id("client", 2) });
    await write("project: refused", "editor", "POST", "/projects", { name: "Mine" });
    const [script] = await handle.db.select().from(scripts).where(eq(scripts.id, id("row", 0)));
    for (const again of ["", " again"]) await write(`script: convert${again}`, "pm", "POST", `/scripts/${script!.id}/convert-to-project`, { projectName: "From a script", idempotencyKey: "golden-convert" });
  });

  it("decisions (#73), tasks and chat mentions (#75)", async () => {
    await write("decision: too long", "pm", "POST", `/review-requests/${id("request", 1)}/decisions`, { decision: "request_changes", reason: "x".repeat(2001) });
    await write("decision: approve", "pm", "POST", `/review-requests/${id("request", 1)}/decisions`, { decision: "approve" });
    await write("decision: not theirs", "editor", "POST", `/review-requests/${id("request", 7)}/decisions`, { decision: "approve" });
    await write("task: create", "pm", "POST", "/tasks", { projectId: id("project", 0), title: "Next cut", assigneeId: user("editor") });
    await write("chat: mention", "pm", "POST", `/channels/${id("row", 1)}/messages`, { body: `Look @[Person editor](${user("editor")}) and @[Person tasked](${user("tasked")})`, mentionUserIds: [user("editor"), user("tasked")] });
  });
});
