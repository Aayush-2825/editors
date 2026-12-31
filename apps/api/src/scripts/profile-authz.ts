/**
 * Measures what authorization costs a request: how many queries, in what order,
 * how long and how many rows. Measurement only; nothing in the product imports it.
 * Results and how to run it: `.planning/investigations/AUTHZ-LOADER-PROFILE.md`.
 *
 *   profile-authz.js fill --scale=20       fills an empty, migrated database
 *   profile-authz.js measure --scale=20 [--runs=30] [--out=<file>.json]
 *
 * It refuses any database that is not named like the throwaway ones of
 * `createTestDatabase`, so it can neither fill nor read the dev database.
 *
 * Queries are timed on the wire, through the `stream` option of `pg`: from the
 * first byte of a statement to `ReadyForQuery`. That sees every query of every
 * pooled connection, also inside transactions, and changes none of them.
 */
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { Socket } from "node:net";
import { performance } from "node:perf_hooks";
import { createAuth, type RedisClientLike } from "@repo/auth";
import {
  clientProjectAccess,
  clients,
  comments,
  createDb,
  createRepository,
  deliverables,
  eq,
  generateId,
  notifications,
  projectContainers,
  projectFiles,
  projectMemberAssignments,
  projects,
  rawFolders,
  reviewDecisions,
  reviewRequestReviewers,
  reviewRequests,
  shareLinks,
  tasks,
  versions,
  workspaceMembers,
  type Database,
  type ScopedRepository,
} from "@repo/db";
import { findWorkspaceBySlug } from "@repo/db/lookups";
import { createStorageClient } from "@repo/storage";
import { buildApiServer } from "../app.js";
import type { DomainConfig } from "../lib/domain.js";
import { seedObjectKeys } from "./seed-object-keys.js";
import { SEED_USERS, SEED_WORKSPACE, type SeedUserKey } from "./seed-data.js";
import { runSeed } from "./seed.js";

/** The names `createTestDatabase` gives (`TEST_DB_PATTERN` in `@repo/db`). */
const THROWAWAY = /^codec_[a-z0-9_]+_test_\d+_\d+$/;
/** For accounts that exist only in the throwaway database. */
const PASSWORD = "ProfileAuthz!2026";
const SECRET = "profile-authz-secret-0123456789abcdef";
const SHARE_TOKEN = "profile-authz-share-token";
const DAY_MS = 86_400_000;
/** Rounds that are not counted: connections, plans and compiled code. */
const WARM_UP = 5;

function throwawayUrl(name: "DATABASE_URL" | "MIGRATOR_DATABASE_URL"): string {
  const value = process.env[name] ?? "";
  const database = URL.canParse(value) ? new URL(value).pathname.slice(1) : "";
  if (!THROWAWAY.test(database)) {
    throw new Error(`${name} must name a throwaway database (codec_<label>_test_<n>_<n>); refusing "${database}".`);
  }
  return value;
}

// ---------------------------------------------------------------- the wire

interface WireQuery {
  sql: string;
  /** Text and parameters: equal for a query that is asked twice. */
  key: string;
  start: number;
  end: number;
  rows: number;
  bytes: number;
}

let recording: WireQuery[] | null = null;

/** A socket to Postgres that notes each statement and when it was answered. */
function tappedSocket(): Socket {
  const socket = new Socket();
  let current: (WireQuery & { hash: ReturnType<typeof createHash> }) | null = null;
  let rest: Buffer = Buffer.alloc(0);

  const begin = (text: string) => {
    current = { sql: text, key: "", start: performance.now(), end: 0, rows: 0, bytes: 0, hash: createHash("sha1").update(text) };
  };
  // Not before: `connect` puts the prototype's `write` back. This listener is there before `pg` adds its own.
  socket.once("connect", () => {
    const write = socket.write.bind(socket) as (...args: unknown[]) => boolean;
    socket.write = ((...args: unknown[]) => {
      const [chunk] = args;
      if (Buffer.isBuffer(chunk)) {
        const code = String.fromCharCode(chunk[0]!);
        // Parse: length, statement name, text. Query: length, text.
        if (code === "P") {
          const from = chunk.indexOf(0, 5) + 1;
          begin(chunk.toString("utf8", from, chunk.indexOf(0, from)));
        } else if (code === "Q") {
          begin(chunk.toString("utf8", 5, chunk.length - 1));
        } else if (code === "B") {
          current?.hash.update(chunk);
        }
      }
      return write(...args);
    }) as Socket["write"];
  });

  socket.on("data", (chunk: Buffer) => {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    let at = 0;
    while (rest.length - at >= 5) {
      const size = 1 + rest.readInt32BE(at + 1);
      if (rest.length - at < size) break;
      const code = String.fromCharCode(rest[at]!);
      if (current) {
        current.bytes += size;
        if (code === "C") current.rows = Number(/(\d+)\0?$/.exec(rest.toString("latin1", at + 5, at + size))?.[1] ?? 0);
        if (code === "Z") {
          const { hash, ...query } = current;
          recording?.push({ ...query, key: hash.digest("hex"), end: performance.now() });
          current = null;
        }
      }
      at += size;
    }
    rest = rest.subarray(at);
  });
  return socket;
}

// ------------------------------------------------------ what a query is for

type Stage = "identity" | "actor" | "context" | "route";

const from = (table: string) => new RegExp(`from "${table}"`);
/** In the order they are tried. A query none of them matches belongs to the route. */
const STEPS: readonly { step: string; stage: Stage; matches: (sql: string) => boolean }[] = [
  { step: "session", stage: "identity", matches: (q) => from("sessions").test(q) },
  { step: "actor", stage: "actor", matches: (q) => /from "workspace_members" left join "project_member_assignments"/.test(q) },
  { step: "guest actor", stage: "actor", matches: (q) => /from "guest_sessions" inner join "guest_identities"/.test(q) && /"expires_at" >/.test(q) && !/display_name/.test(q) },
  { step: "ctx workspace", stage: "context", matches: (q) => /from "workspaces" left join "workspace_members"/.test(q) },
  { step: "ctx deliverables", stage: "context", matches: (q) => /from "deliverables" left join "share_links"/.test(q) },
  { step: "ctx projects", stage: "context", matches: (q) => /from "projects" left join "tasks"/.test(q) },
  { step: "ctx versions", stage: "context", matches: (q) => /from "versions" left join "comments"/.test(q) },
  { step: "ctx requests", stage: "context", matches: (q) => /from "review_requests" left join "review_request_reviewers"/.test(q) && !/"users"/.test(q) },
  { step: "ctx containers", stage: "context", matches: (q) => /AS leads\s+FROM "project_containers"/.test(q) },
  { step: "ctx raw", stage: "context", matches: (q) => /SELECT '(folder|file)' AS kind, id, project_id, (created|uploaded)_by/.test(q) },
];

/** Before the actor is known every query is about who is asking. */
function classify(queries: readonly WireQuery[], signedIn: boolean) {
  const actorAt = queries.findIndex((query) => STEPS[1]!.matches(query.sql));
  return queries.map((query, index) => {
    const known = STEPS.find(({ matches }) => matches(query.sql));
    if (known) return { ...query, step: known.step, stage: known.stage };
    if (signedIn && index < actorAt) {
      const table = /from "(\w+)"/.exec(query.sql)?.[1] ?? "?";
      return { ...query, step: table, stage: "identity" as const };
    }
    return { ...query, step: "route", stage: "route" as const };
  });
}

// -------------------------------------------------------------- the fixture

const domainConfig: DomainConfig = {
  nodeEnv: "test",
  rootDomain: "localhost",
  appDomain: "localhost",
  apiDomain: "localhost",
  realtimeDomain: "localhost",
  appUrl: "http://localhost:3000",
  apiUrl: "http://localhost:4000",
};

/** Sessions in memory, where production has them in Redis: neither is a query. */
function memoryRedis(): RedisClientLike {
  const held = new Map<string, string>();
  return {
    get: async (key) => held.get(key) ?? null,
    set: async (key, value) => void held.set(key, value),
    del: async (...keys) => keys.filter((key) => held.delete(key)).length,
  };
}

const authFor = (db: Database, options: { redis?: RedisClientLike } = {}) =>
  createAuth({
    db,
    ...options,
    secret: SECRET,
    baseURL: domainConfig.apiUrl,
    appURL: domainConfig.appUrl,
    rootDomain: "localhost",
    nodeEnv: "test",
    allowPublicSignUp: true,
    sendEmail: async () => undefined,
  });

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** The rows of the seed that the ids below come from. */
async function seededRows(repo: ScopedRepository) {
  const members = await repo.select().from(workspaceMembers).orderBy(workspaceMembers.createdAt);
  const [client] = await repo.select().from(clients).where(eq(clients.name, "Nimbus Foods"));
  const [project] = await repo.select().from(projects).where(eq(projects.name, "Spring Launch"));
  const seeded = await repo.select().from(tasks).where(eq(tasks.projectId, project!.id));
  return { members, client: client!, project: project!, tasks: seeded };
}

/**
 * `scale` 1 is `pnpm db:seed` plus the few rows the routes need to answer with
 * something (raw footage, a container, notices, an open request, a link whose
 * token is known). Each further step adds one more of everything the seed holds.
 * Half of it lands in the measured project, the rest each in a project of its own.
 */
async function fill(scale: number): Promise<void> {
  const handle = createDb(throwawayUrl("MIGRATOR_DATABASE_URL"));
  try {
    const { db } = handle;
    const auth = authFor(db);
    const signUp = async (input: { name: string; email: string; password: string }) => (await auth.api.signUpEmail({ body: input })).user.id;
    const { workspaceId, userIds, created } = await runSeed({
      db,
      profile: "demo",
      password: PASSWORD,
      signUp,
      storage: { putObjectFromFile: async () => undefined },
      enqueueTranscode: async () => undefined,
      makeClip: async (_version, outPath) => writeFile(outPath, Buffer.alloc(2048, 1)),
    });
    if (!created) throw new Error("The database is already filled.");
    const repo = createRepository(db).systemScope(workspaceId, "authorization profile");
    // The worker would have done this.
    await repo.update(versions).set({ processingStatus: "ready", fpsNum: 25, fpsDen: 1, durationFrames: 125 });

    const seeded = await seededRows(repo);
    const memberOf = (key: SeedUserKey) => seeded.members.find((member) => member.userId === userIds[key])!.id;
    const statusOf = (title: string) => seeded.tasks.find((task) => task.title === title)!.statusId;

    // Five more people for every step, as the seed has five: 95 at scale 20.
    const people: { userId: string; memberId: string }[] = [];
    const wanted = (scale - 1) * SEED_USERS.length;
    for (let first = 0; first < wanted; first += 10) {
      const batch = Array.from({ length: Math.min(10, wanted - first) }, (_, n) => first + n);
      people.push(
        ...(await Promise.all(
          batch.map(async (n) => ({
            userId: await signUp({ name: `Crew ${n}`, email: `crew${n}@starship.test`, password: PASSWORD }),
            memberId: generateId(),
          })),
        )),
      );
    }
    if (people.length > 0) {
      await repo.insert(workspaceMembers).values(people.map(({ userId, memberId }) => ({ id: memberId, userId, role: "editor" as const })));
    }

    const top = generateId();
    await repo.insert(projectContainers).values({ id: top, clientId: seeded.client.id, depth: 1, name: "Campaigns" });
    await repo.insert(shareLinks).values({
      id: generateId(),
      tokenHash: sha256(SHARE_TOKEN),
      scopeType: "project",
      projectId: seeded.project.id,
      canComment: true,
      canApprove: true,
      createdById: userIds.pm,
    });

    for (let step = 0; step < scale; step++) {
      let projectId = seeded.project.id;
      const measured = step % 2 === 0;
      const editorId = measured ? userIds.editor : people[step]!.userId;
      if (step > 0) {
        // A quarter of the new projects are the measured client's, so the portal and the tree grow too.
        const nimbus = step % 4 === 1 || step % 4 === 2;
        const clientId = nimbus ? seeded.client.id : generateId();
        if (!nimbus) await repo.insert(clients).values({ id: clientId, name: `Client ${step}` });
        const added = generateId();
        await repo.insert(projects).values({
          id: added,
          clientId,
          containerId: step % 4 === 1 ? top : null,
          name: `Campaign ${step}`,
          status: "active",
          createdById: userIds.pm,
        });
        const crew = [memberOf("pm"), measured ? memberOf("editor") : people[step]!.memberId, people[step + scale]!.memberId];
        await repo.insert(projectMemberAssignments).values(crew.map((memberId) => ({ id: generateId(), projectId: added, memberId })));
        if (nimbus) {
          await repo
            .insert(clientProjectAccess)
            .values({ id: generateId(), clientId, memberId: memberOf("client"), projectId: added });
        }
        if (!measured) projectId = added;
        await addVideos(repo, { step, projectId, editorId, userIds, statusOf });
      }
      await addRaw(repo, { step, projectId, editorId });
      await addNotices(repo, { step, projectId, userIds });
    }

    // One open request for the project manager, on the seed's own draft, so the review page and the inbox have one.
    const [reel] = await repo.select().from(deliverables).where(eq(deliverables.name, "Reel 1 – 9:16"));
    await openRequest(repo, { projectId: seeded.project.id, deliverableId: reel!.id, versionId: reel!.currentVersionId!, userIds });
    console.log(`Filled at ${scale}x: run ANALYZE before measuring.`);
  } finally {
    await handle.close();
  }
}

type UserIds = Record<SeedUserKey, string>;

async function openRequest(repo: ScopedRepository, at: { projectId: string; deliverableId: string; versionId: string; userIds: UserIds }) {
  const requestId = generateId();
  const { userIds, ...ids } = at;
  await repo.insert(reviewRequests).values({ id: requestId, ...ids, stage: "internal", statusBefore: "draft", requestedBy: userIds.editor });
  await repo.insert(reviewRequestReviewers).values({ id: generateId(), requestId, userId: userIds.pm });
  await repo.update(versions).set({ reviewStatus: "in_review" }).where(eq(versions.id, ids.versionId));
  await repo.update(deliverables).set({ status: "in_review" }).where(eq(deliverables.id, ids.deliverableId));
}

/** What the seed's project holds: an approved film with two versions and its history, and a reel in review. */
async function addVideos(
  repo: ScopedRepository,
  at: { step: number; projectId: string; editorId: string; userIds: UserIds; statusOf: (title: string) => string },
) {
  const { step, projectId, editorId, userIds, statusOf } = at;
  const [film, reel] = [
    { taskId: generateId(), id: generateId(), title: "Hero film 60s", versions: [generateId(), generateId()] },
    { taskId: generateId(), id: generateId(), title: "Reel 1 – 9:16", versions: [generateId()] },
  ] as const;
  for (const video of [film, reel]) {
    const approved = video === film;
    await repo.insert(tasks).values({
      id: video.taskId,
      projectId,
      statusId: statusOf(video.title),
      assigneeId: editorId,
      createdById: userIds.pm,
      title: `${video.title} ${step}`,
      dueAt: new Date(Date.now() + 10 * DAY_MS),
    });
    await repo.insert(deliverables).values({
      id: video.id,
      projectId,
      taskId: video.taskId,
      name: `${video.title} ${step}`,
      createdById: editorId,
      payableEditorId: editorId,
      status: approved ? "approved" : "draft",
    });
    for (const [index, id] of video.versions.entries()) {
      const last = index === video.versions.length - 1;
      const keys = seedObjectKeys({ workspaceId: repo.workspaceId, assetId: video.id, versionId: id, versionNumber: index + 1, fileName: "cut.mp4" });
      await repo.insert(versions).values({
        id,
        deliverableId: video.id,
        versionNumber: index + 1,
        originalKey: keys.originalKey,
        posterKey: `${keys.previewPrefix}/poster.jpg`,
        uploadedBy: editorId,
        processingStatus: "ready",
        reviewStatus: approved ? (last ? "approved" : "superseded") : "draft",
        isClientVisible: approved && last,
        fpsNum: 25,
        fpsDen: 1,
        durationFrames: 125,
      });
      await repo.insert(comments).values(
        (["internal", "client"] as const).map((audience) => ({
          id: generateId(),
          versionId: id,
          authorUserId: audience === "client" ? userIds.client : userIds.pm,
          audience,
          body: { type: "doc" },
          plainText: "The logo lands late.",
          frame: 40,
        })),
      );
    }
    await repo.update(deliverables).set({ currentVersionId: video.versions.at(-1)! }).where(eq(deliverables.id, video.id));
  }

  // The film's three closed requests, each decided by its first reviewer.
  const closed = [
    { versionId: film.versions[0], stage: "internal", by: userIds.pm, decision: "request_changes", status: "changes_requested" },
    { versionId: film.versions[1], stage: "internal", by: userIds.pm, decision: "approve", status: "approved" },
    { versionId: film.versions[1], stage: "client", by: userIds.client, decision: "approve", status: "approved" },
  ] as const;
  for (const { versionId, stage, by, decision, status } of closed) {
    const [requestId, reviewerId] = [generateId(), generateId()];
    await repo.insert(reviewRequests).values({
      id: requestId,
      projectId,
      clientId: (await repo.select({ clientId: projects.clientId }).from(projects).where(eq(projects.id, projectId)))[0]!.clientId,
      deliverableId: film.id,
      versionId,
      stage,
      status,
      statusBefore: stage === "client" ? "internal_approved" : "draft",
      requestedBy: editorId,
      closedAt: new Date(),
    });
    await repo.insert(reviewRequestReviewers).values({ id: reviewerId, requestId, userId: by, state: decision === "approve" ? "approved" : "changes_requested" });
    await repo.insert(reviewDecisions).values({
      id: generateId(),
      requestId,
      reviewerId,
      decision,
      decidedByKind: stage === "client" ? "client" : "member",
      decidedById: by,
    });
  }
  await openRequest(repo, { projectId, deliverableId: reel.id, versionId: reel.versions[0], userIds });
}

/** A folder and two files at the raw root. */
async function addRaw(repo: ScopedRepository, { step, projectId, editorId }: { step: number; projectId: string; editorId: string }) {
  await repo.insert(rawFolders).values({ id: generateId(), projectId, depth: 1, name: `Shoot day ${step}`, createdById: editorId });
  await repo.insert(projectFiles).values(
    ["A001.mov", "A002.mov"].map((name) => {
      const id = generateId();
      return {
        id,
        projectId,
        name: `${step} ${name}`,
        kind: "raw" as const,
        mimeType: "video/quicktime",
        sizeBytes: 1_000,
        objectKey: `workspaces/${repo.workspaceId}/uploads/${id}/original`,
        uploadedBy: editorId,
      };
    }),
  );
}

/** Two notices about the project for each of the people the seed names. */
async function addNotices(repo: ScopedRepository, { step, projectId, userIds }: { step: number; projectId: string; userIds: UserIds }) {
  await repo.insert(notifications).values(
    Object.values(userIds).flatMap((userId) =>
      (["task_assigned", "version_ready"] as const).map((type) => ({
        id: generateId(),
        userId,
        type,
        title: `Campaign ${step}`,
        body: "Moved on.",
        projectId,
        targetType: "project",
        targetId: projectId,
        actor: { kind: "member", id: userIds.pm },
      })),
    ),
  );
}

// ---------------------------------------------------------- the measurement

type Who = "pm" | "editor" | "owner" | "client" | "guest";

interface Summary {
  name: string;
  who: Who;
  url: string;
  bytes: number;
  queries: number;
  /** The counts of the runs that differ from it. */
  unusual: number[];
  /** The longest chain in which each query waited for the one before: the round trips that are paid for. */
  depth: number;
  repeated: number;
  requestMs: { p50: number; p95: number };
  databaseMs: number;
  stages: Record<Stage, { queries: number; ms: number; rows: number }>;
  steps: { step: string; stage: Stage; ms: number; rows: number; bytes: number; repeats: boolean; sql: string }[];
}

const percentile = (values: readonly number[], share: number) =>
  [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * share))]!;
const rounded = (value: number) => Math.round(value * 100) / 100;

/** The longest chain of queries that each started only once the one before had ended. */
function depthOf(queries: readonly WireQuery[]): number {
  let depth = 0;
  let ended = -1;
  for (const { start, end } of [...queries].sort((a, b) => a.end - b.end)) {
    if (start < ended) continue;
    depth += 1;
    ended = end;
  }
  return depth;
}

async function measure(scale: number, runs: number, out: string | undefined): Promise<void> {
  const handle = createDb(throwawayUrl("DATABASE_URL"), { stream: tappedSocket });
  const { db } = handle;
  const auth = authFor(db, { redis: memoryRedis() });
  const app = await buildApiServer({
    db,
    auth,
    domainConfig,
    sendEmail: async () => undefined,
    rateLimitMax: 1_000_000,
    // Signing a URL is local work; nothing here reaches a bucket.
    storage: createStorageClient({ endpoint: "http://localhost:9000", region: "auto", bucket: "profile", accessKeyId: "none", secretAccessKey: "none" }),
  });
  await app.ready();
  try {
    const workspace = await findWorkspaceBySlug(db, SEED_WORKSPACE.slug);
    if (!workspace) throw new Error("Fill the database first.");
    const repo = createRepository(db).systemScope(workspace.workspaceId, "authorization profile");
    const seeded = await seededRows(repo);
    const [film] = await repo.select().from(deliverables).where(eq(deliverables.name, "Hero film 60s"));
    const project = `/api/v1/workspace/projects/${seeded.project.id}`;
    const video = `/api/v1/workspace/videos/versions/${film!.currentVersionId!}`;

    const cookiesOf = (response: { headers: Record<string, unknown> }) =>
      [response.headers["set-cookie"] ?? []].flat().map((entry) => String(entry).split(";")[0]!);
    const cookies = new Map<Who, string[]>();
    for (const who of ["owner", "pm", "editor", "client"] as const) {
      const { email } = SEED_USERS.find((user) => user.key === who)!;
      const response = await app.inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        headers: { origin: domainConfig.appUrl },
        payload: { email, password: PASSWORD },
      });
      if (response.statusCode !== 200) throw new Error(`Sign-in as ${who} answered ${response.statusCode}.`);
      cookies.set(who, cookiesOf(response));
    }
    const entered = await app.inject({
      method: "POST",
      url: `/api/v1/share/${SHARE_TOKEN}/guest`,
      payload: { name: "Owen Blake", email: "owen@nimbusfoods.test" },
    });
    if (entered.statusCode !== 200) throw new Error(`Entering the link answered ${entered.statusCode}.`);
    cookies.set("guest", cookiesOf(entered));

    const send = async (who: Who, url: string, only?: (cookie: string) => boolean) => {
      const jar = cookies.get(who)!;
      const response = await app.inject({
        method: "GET",
        url,
        headers: { cookie: (only ? jar.filter(only) : jar).join("; "), ...(who === "guest" ? {} : { "x-workspace-slug": SEED_WORKSPACE.slug }) },
      });
      if (response.statusCode !== 200) throw new Error(`${url} as ${who} answered ${response.statusCode}: ${response.body.slice(0, 200)}`);
      return response;
    };

    const staff = (name: string, url: string) => (["pm", "editor"] as const).map((who) => ({ name, who: who as Who, url }));
    const cases: { name: string; who: Who; url: string }[] = [
      ...staff("project workspace", `${project}/workspace`),
      ...staff("edited list", `${project}/edited`),
      ...staff("raw list", `${project}/raw`),
      ...staff("tasks", `/api/v1/workspace/tasks?projectId=${seeded.project.id}`),
      ...staff("tasks board", `/api/v1/workspace/tasks/kanban?projectId=${seeded.project.id}`),
      ...staff("review page", video),
      { name: "review page", who: "client", url: video },
      ...staff("inbox (updates)", "/api/v1/workspace/inbox?tab=updates"),
      { name: "inbox (needs review)", who: "pm", url: "/api/v1/workspace/inbox?tab=needs_review" },
      { name: "portal home", who: "client", url: "/api/v1/workspace/portal" },
      { name: "guest share view", who: "guest", url: `/api/v1/share/${SHARE_TOKEN}` },
      ...staff("tree", `/api/v1/workspace/hierarchy/nodes?clientId=${seeded.client.id}`),
      { name: "home", who: "owner", url: "/api/v1/workspace/home" },
      ...staff("home", "/api/v1/workspace/home"),
    ];

    // Round after round over every route, so that whatever else the computer does falls on all of them alike.
    const measured = cases.map((at) => ({ ...at, bytes: 0, times: [] as number[], seen: [] as ReturnType<typeof classify>[] }));
    for (let round = -WARM_UP; round < runs; round++) {
      for (const at of measured) {
        recording = [];
        const from = performance.now();
        const response = await send(at.who, at.url);
        const took = performance.now() - from;
        const queries = recording;
        recording = null;
        if (round < 0) continue;
        at.times.push(took);
        at.seen.push(classify(queries, at.who !== "guest"));
        at.bytes = response.rawPayload.length;
      }
    }

    const summaries: Summary[] = [];
    for (const { name, who, url, bytes, times: allTimes, seen: all } of measured) {
      // An opening by someone outside is written down again after a while (`noteVersionsOpened`,
      // `noteOpened`): that view asks more. The usual one is described, the others are counted.
      const queries = percentile(all.map((run) => run.length), 0.5);
      if (queries === 0) throw new Error(`${name} made no query: the tap does not work.`);
      const seen = all.filter((run) => run.length === queries);
      const times = allTimes.filter((_, index) => all[index]!.length === queries);
      const [first] = seen;
      // The nth query of every run is the same one, unless some run side by side: then its time is one of theirs.
      const steps = first!.map((query, index) => ({
        step: query.step,
        stage: query.stage,
        ms: rounded(percentile(seen.map((run) => run[index]!.end - run[index]!.start), 0.5)),
        rows: query.rows,
        bytes: query.bytes,
        repeats: first!.slice(0, index).some((earlier) => earlier.key === query.key),
        sql: query.sql,
      }));
      const stageOf = (stage: Stage) => {
        const own = steps.filter((step) => step.stage === stage);
        return { queries: own.length, ms: rounded(own.reduce((sum, { ms }) => sum + ms, 0)), rows: own.reduce((sum, { rows }) => sum + rows, 0) };
      };
      summaries.push({
        name,
        who,
        url,
        bytes,
        queries,
        unusual: all.filter((run) => run.length !== queries).map((run) => run.length),
        depth: percentile(seen.map(depthOf), 0.5),
        repeated: steps.filter(({ repeats }) => repeats).length,
        requestMs: { p50: rounded(percentile(times, 0.5)), p95: rounded(percentile(times, 0.95)) },
        databaseMs: rounded(steps.reduce((sum, { ms }) => sum + ms, 0)),
        stages: { identity: stageOf("identity"), actor: stageOf("actor"), context: stageOf("context"), route: stageOf("route") },
        steps,
      });
    }

    // A browser sends both cookies. Without the cached one the session comes from Redis; without Redis, from here.
    recording = [];
    await send("pm", `${project}/workspace`, (cookie) => !cookie.includes("session_data"));
    const withoutCookieCache = recording.length;
    recording = null;

    printTable(scale, summaries, withoutCookieCache);
    if (out) await writeFile(out, JSON.stringify({ scale, runs, withoutCookieCache, summaries }, null, 1));
  } finally {
    recording = null;
    await app.close();
    await handle.close();
  }
}

function printTable(scale: number, summaries: readonly Summary[], withoutCookieCache: number): void {
  console.log(`\n### ${scale}x\n`);
  console.log("| Route | As | Queries | Identity | Actor | Context | Route | In sequence | Repeated | Request p50 / p95 ms | Database ms | Actor rows |");
  console.log("|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const { name, who, queries, depth, repeated, requestMs, databaseMs, stages } of summaries) {
    const cell = (stage: Stage) => `${stages[stage].queries} (${stages[stage].ms})`;
    console.log(
      `| ${name} | ${who} | ${queries} | ${cell("identity")} | ${cell("actor")} | ${cell("context")} | ${cell("route")} | ${depth} | ${repeated} | ${requestMs.p50} / ${requestMs.p95} | ${databaseMs} | ${stages.actor.rows} |`,
    );
  }
  for (const { name, who, unusual } of summaries) {
    if (unusual.length > 0) console.log(`\n${name} as ${who}: ${unusual.length} runs left out, of ${[...new Set(unusual)].join(", ")} queries.`);
  }
  console.log(`\nProject workspace without the cached session cookie: ${withoutCookieCache} queries.`);
}

const option = (name: string) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const positive = (name: string, fallback: number) => {
  const value = Number(option(name) ?? fallback);
  if (!Number.isInteger(value) || value < 1) throw new Error(`--${name} must be a whole number above zero.`);
  return value;
};

const [command] = process.argv.slice(2);
const scale = positive("scale", 1);
if (command === "fill") await fill(scale);
else if (command === "measure") await measure(scale, positive("runs", 30), option("out"));
else throw new Error("Usage: profile-authz.js fill|measure --scale=<n> [--runs=<n>] [--out=<file>]");
