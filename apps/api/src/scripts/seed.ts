/**
 * `pnpm db:seed` — demo workspace for local development (ARCHITECTURE §7.4, D14).
 *
 * PHASE 4.5 EXCEPTION (approved for A1): this seed writes status columns
 * directly, because `@repo/domain` (A3) does not exist yet. A3 routes its
 * state changes through domain commands. Review history: `seed-review-history.ts`.
 * Do not copy this pattern into application code.
 */
import { execFile } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { createAuth, createRedisClient } from "@repo/auth";
import {
  and,
  auditLogs,
  clientProjectAccess,
  clients,
  createDb,
  createRepository,
  eq,
  generateId,
  inArray,
  projectMemberAssignments,
  projects,
  tasks,
  users,
  DEFAULT_PLAN_CONFIG,
  deliverables,
  versions,
  workspaceMembers,
  type Database,
  type ScopedRepository,
  workspaces,
} from "@repo/db";
import {
  createGlobalRepo,
  provisionWorkspace,
  type GlobalRepository,
} from "@repo/db/global";
import type { StorageClient } from "@repo/storage";
import { createStorageClient } from "@repo/storage";
import { loadApiEnv } from "../env.js";
import { createBullmqVideoQueue, type VideoTranscodeJobPayload } from "../services/video-queue.js";
import { ensureWorkspaceWorkflowStatuses } from "../services/workflow-service.js";
import {
  parseSeedProfile,
  profileIncludes,
  SEED_CLIENT,
  SEED_FPS,
  SEED_HERO,
  SEED_PROJECT,
  SEED_PROJECT_STAFF,
  SEED_REEL,
  SEED_TASKS,
  SEED_USERS,
  SEED_WORKSPACE,
  type SeedDeliverable,
  type SeedProfile,
  type SeedUserKey,
} from "./seed-data.js";
import { generateNKeysBetween } from "fractional-indexing";
import { seedObjectKeys } from "./seed-object-keys.js";
import { seedReviewHistory } from "./seed-review-history.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const execFileAsync = promisify(execFile);

export interface SeedDeps {
  db: Database;
  profile: SeedProfile;
  /** Creates a credential user and returns its id (Better Auth in production use). */
  signUp: (input: { name: string; email: string; password: string }) => Promise<string>;
  password: string;
  /** Required for the `demo` profile (media upload + transcode). */
  storage?: Pick<StorageClient, "putObjectFromFile">;
  enqueueTranscode?: (payload: VideoTranscodeJobPayload) => Promise<void>;
  /** Writes a synthetic clip for the given version number to `outPath`. */
  makeClip?: (
    versionNumber: number,
    outPath: string,
    frameSize: SeedDeliverable["frameSize"],
  ) => Promise<void>;
  now?: Date;
  log?: (message: string) => void;
}

export interface SeedResult {
  created: boolean;
  workspaceId: string;
  userIds: Record<SeedUserKey, string>;
  versionIds: string[];
}

/** Creates the seed workspace once; a second run is a no-op. */
export async function runSeed(deps: SeedDeps): Promise<SeedResult> {
  const log = deps.log ?? (() => undefined);
  const now = deps.now ?? new Date();
  const include = profileIncludes(deps.profile);

  const globalRepo = createGlobalRepo(deps.db);

  const [existing] = await globalRepo
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.slug, SEED_WORKSPACE.slug))
    .limit(1);
  if (existing) {
    log(`Workspace "${SEED_WORKSPACE.slug}" already exists; nothing to do.`);
    return {
      created: false,
      workspaceId: existing.id,
      userIds: await existingUserIds(globalRepo),
      versionIds: [],
    };
  }

  if (include.deliverables && (!deps.storage || !deps.enqueueTranscode || !deps.makeClip)) {
    throw new Error("The demo profile needs storage, a transcode queue and a clip generator.");
  }

  // Users go through Better Auth so their credentials are real and hashed.
  const userIds = {} as Record<SeedUserKey, string>;
  for (const user of SEED_USERS) {
    userIds[user.key] = await deps.signUp({
      name: user.name,
      email: user.email,
      password: deps.password,
    });
  }
  await globalRepo
    .update(users)
    .set({ emailVerified: true, updatedAt: now })
    .where(inArray(users.id, Object.values(userIds)));

  const workspaceId = generateId();
  const clientId = generateId();
  const projectId = generateId();
  const memberIds = {} as Record<SeedUserKey, string>;

  const workspaceRow = {
    id: workspaceId,
    name: SEED_WORKSPACE.name,
    slug: SEED_WORKSPACE.slug,
    status: "active" as const,
    setupFeeStatus: "waived" as const,
    planConfig: {
      ...DEFAULT_PLAN_CONFIG,
      priceCents: 9900,
      currency: "USD",
      storagePricePerGbCents: 500,
    },
    payoutsEnabled: false,
  };

  await provisionWorkspace(deps.db, workspaceRow, async (tx) => {
    const clientUser = SEED_USERS.find((u) => u.key === "client")!;
    await tx.insert(clients).values({
      id: clientId,
      workspaceId,
      name: SEED_CLIENT.name,
      company: SEED_CLIENT.company,
      contactEmail: clientUser.email,
    });

    for (const user of SEED_USERS) {
      memberIds[user.key] = generateId();
      await tx.insert(workspaceMembers).values({
        id: memberIds[user.key],
        workspaceId,
        userId: userIds[user.key],
        role: user.role,
        employmentType: "in_house",
        clientId: user.key === "client" ? clientId : null,
      });
    }

    await tx.insert(projects).values({
      id: projectId,
      workspaceId,
      clientId,
      name: SEED_PROJECT.name,
      description: SEED_PROJECT.description,
      status: "active",
      dueAt: new Date(now.getTime() + SEED_PROJECT.dueInDays * DAY_MS),
      createdById: userIds.pm,
    });

    for (const key of SEED_PROJECT_STAFF) {
      await tx.insert(projectMemberAssignments).values({
        id: generateId(),
        workspaceId,
        projectId,
        memberId: memberIds[key],
        assignedById: userIds.owner,
      });
    }

    await tx.insert(clientProjectAccess).values({
      id: generateId(),
      workspaceId,
      clientId,
      memberId: memberIds.client,
      projectId,
    });
  });

  const repo = createRepository(deps.db).systemScope(workspaceId, "seed demo workspace");
  const statuses = await ensureWorkspaceWorkflowStatuses(repo);
  const statusIdFor = (category: string) => {
    // §4.3: the lowest-position status in the category.
    const status = statuses.find((s) => s.systemCategory === category);
    if (!status) throw new Error(`No workflow status for category ${category}.`);
    return status.id;
  };

  const taskIds = new Map<string, string>();
  if (include.tasks) {
    const positions = generateNKeysBetween(null, null, SEED_TASKS.length);
    for (const [index, task] of SEED_TASKS.entries()) {
      const id = generateId();
      taskIds.set(task.title, id);
      await repo.insert(tasks).values({
        id,
        workspaceId,
        projectId,
        statusId: statusIdFor(task.category),
        assigneeId: userIds[task.assignee],
        createdById: userIds.pm,
        title: task.title,
        description: task.description,
        priority: task.priority,
        dueAt: new Date(now.getTime() + task.dueInDays * DAY_MS),
        position: positions[index]!,
      });
    }
  }

  const versionIds: string[] = [];
  if (include.deliverables) {
    const target = { deps, repo, workspaceId, projectId, userIds, taskIds, now, log };
    const hero = await seedDeliverable(target, SEED_HERO);
    const reel = await seedDeliverable(target, SEED_REEL);
    versionIds.push(...hero.versions.map((v) => v.id), ...reel.versions.map((v) => v.id));

    const [v1, v2] = hero.versions;
    await seedReviewHistory(repo, {
      workspaceId,
      projectId,
      deliverableId: hero.id,
      userIds,
      fps: SEED_FPS,
      v1: v1!,
      v2: v2!,
    });
  }

  await repo.insert(auditLogs).values({
    id: generateId(),
    workspaceId,
    actorUserId: null,
    action: "seed.completed",
    targetType: "workspace",
    targetId: workspaceId,
    metadata: { profile: deps.profile, users: SEED_USERS.length, versions: versionIds.length },
  });

  log(`Seeded "${SEED_WORKSPACE.name}" (${deps.profile} profile).`);
  return { created: true, workspaceId, userIds, versionIds };
}

/** One deliverable with its uploaded versions, each queued for transcoding. */
async function seedDeliverable(
  target: {
    deps: SeedDeps;
    repo: ScopedRepository;
    workspaceId: string;
    projectId: string;
    userIds: Record<SeedUserKey, string>;
    taskIds: ReadonlyMap<string, string>;
    now: Date;
    log: (message: string) => void;
  },
  spec: SeedDeliverable,
): Promise<{ id: string; versions: { id: string; uploadedAt: Date }[] }> {
  const { deps, repo, workspaceId, projectId, userIds, now, log } = target;
  const assetId = generateId();
  const uploaderId = userIds[spec.uploadedBy];
  const daysBefore = (days: number) => new Date(now.getTime() - days * DAY_MS);
  await repo.insert(deliverables).values({
    id: assetId,
    workspaceId,
    projectId,
    taskId: target.taskIds.get(spec.taskTitle) ?? null,
    name: spec.title,
    createdById: uploaderId,
    payableEditorId: uploaderId,
    createdAt: daysBefore(Math.max(...spec.versions.map((v) => v.daysAgo))),
  });

  const seeded: { id: string; uploadedAt: Date }[] = [];
  const workDir = await mkdtemp(path.join(tmpdir(), "codec-seed-"));
  try {
    for (const version of spec.versions) {
      const versionId = generateId();
      const clipPath = path.join(workDir, version.fileName);
      await deps.makeClip!(version.versionNumber, clipPath, spec.frameSize);
      const { size } = await stat(clipPath);
      const keys = seedObjectKeys({
        workspaceId,
        assetId,
        versionId,
        versionNumber: version.versionNumber,
        fileName: version.fileName,
      });

      await deps.storage!.putObjectFromFile(keys.originalKey, clipPath, "video/mp4");
      const createdAt = daysBefore(version.daysAgo);
      await repo.insert(versions).values({
        id: versionId,
        workspaceId,
        deliverableId: assetId,
        versionNumber: version.versionNumber,
        originalKey: keys.originalKey,
        sizeBytes: size,
        // The worker moves it to `ready` once it has transcoded the clip.
        processingStatus: "processing",
        isClientVisible: false,
        uploadedBy: uploaderId,
        createdAt,
        updatedAt: createdAt,
      });
      await repo
        .update(deliverables)
        .set({ currentVersionId: versionId })
        .where(eq(deliverables.id, assetId));
      await deps.enqueueTranscode!({
        workspaceId,
        assetId,
        versionId,
        originalObjectKey: keys.originalKey,
        previewPrefix: keys.previewPrefix,
      });
      seeded.push({ id: versionId, uploadedAt: createdAt });
      log(`Queued v${version.versionNumber} of "${spec.title}" for transcode.`);
    }
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
  return { id: assetId, versions: seeded };
}

async function existingUserIds(db: GlobalRepository): Promise<Record<SeedUserKey, string>> {
  const rows = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(inArray(users.email, SEED_USERS.map((u) => u.email)));
  const byEmail = new Map(rows.map((r) => [r.email, r.id]));
  return Object.fromEntries(
    SEED_USERS.map((u) => [u.key, byEmail.get(u.email) ?? ""]),
  ) as Record<SeedUserKey, string>;
}

/** Synthetic test pattern + tone; v2 uses a different pattern so versions are distinguishable. */
export function createFfmpegClipMaker(ffmpegPath = process.env.FFMPEG_PATH ?? "ffmpeg") {
  return async (
    versionNumber: number,
    outPath: string,
    { width, height }: SeedDeliverable["frameSize"],
  ) => {
    const pattern = versionNumber % 2 === 1 ? "testsrc2" : "smptehdbars";
    await execFileAsync(ffmpegPath, [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      `${pattern}=size=${width}x${height}:rate=${SEED_FPS}:duration=5`,
      "-f",
      "lavfi",
      "-i",
      `sine=frequency=${330 + versionNumber * 110}:duration=5`,
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-shortest",
      "-movflags",
      "+faststart",
      outPath,
    ]);
  };
}

export async function waitForVersionsReady(
  repo: ScopedRepository,
  versionIds: readonly string[],
  timeoutMs: number,
  log: (message: string) => void,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rows = await repo
      .select({ id: versions.id, status: versions.processingStatus })
      .from(versions)
      .where(and(inArray(versions.id, [...versionIds])));
    const failed = rows.filter((r) => r.status === "failed");
    if (failed.length > 0) {
      throw new Error(`Transcode failed for ${failed.length} seeded version(s). Check the worker log.`);
    }
    if (rows.length === versionIds.length && rows.every((r) => r.status === "ready")) {
      log("All seeded versions are ready.");
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  throw new Error("Timed out waiting for seeded versions to transcode. Is the worker running?");
}

async function main(): Promise<void> {
  const env = loadApiEnv();
  if (env.nodeEnv === "production") {
    throw new Error("Refusing to seed demo data when NODE_ENV=production.");
  }
  if (!env.betterAuthSecret || env.betterAuthSecret.length < 32) {
    throw new Error("BETTER_AUTH_SECRET must be set (>= 32 chars). Ensure root .env is loaded.");
  }
  const password = process.env.SEED_PASSWORD ?? "";
  if (password.length < 12) {
    throw new Error("SEED_PASSWORD must be set to at least 12 characters (see .env.example).");
  }

  const profile = parseSeedProfile(process.argv);
  const wait = process.argv.includes("--wait");
  // The seed is a maintenance task: it connects as app_migrator, not as the services.
  const databaseUrl = process.env.MIGRATOR_DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("MIGRATOR_DATABASE_URL must be set (see .env.example).");
  }
  const handle = createDb(databaseUrl);
  const include = profileIncludes(profile);
  const redis = include.deliverables ? createRedisClient(env.redisUrl) : null;
  const queue = redis ? createBullmqVideoQueue(redis) : null;

  try {
    const auth = createAuth({
      db: handle.db,
      secret: env.betterAuthSecret,
      baseURL: env.betterAuthUrl,
      appURL: env.appUrl,
      rootDomain: env.rootDomain,
      appDomain: env.appDomain,
      realtimeDomain: env.realtimeDomain,
      nodeEnv: env.nodeEnv,
      rateLimitEnabled: false,
      allowPublicSignUp: true,
      requireEmailVerification: false,
      sendEmail: async () => {},
    });

    const result = await runSeed({
      db: handle.db,
      profile,
      password,
      signUp: async (input) => (await auth.api.signUpEmail({ body: input })).user.id,
      storage: include.deliverables
        ? createStorageClient({
            endpoint: env.s3Endpoint,
            region: env.s3Region,
            bucket: env.s3Bucket,
            accessKeyId: env.s3AccessKeyId,
            secretAccessKey: env.s3SecretAccessKey,
          })
        : undefined,
      enqueueTranscode: queue ? (payload) => queue.enqueueTranscode(payload) : undefined,
      makeClip: include.deliverables ? createFfmpegClipMaker() : undefined,
      log: (message) => console.log(message),
    });

    if (result.created) {
      console.log(`Users (password from SEED_PASSWORD): ${SEED_USERS.map((u) => u.email).join(", ")}`);
      if (result.versionIds.length > 0) {
        if (wait) {
          const repo = createRepository(handle.db).systemScope(result.workspaceId, "wait for seed media");
          await waitForVersionsReady(repo, result.versionIds, 5 * 60_000, console.log);
        } else {
          console.log("Start the worker (pnpm dev) to transcode the seeded versions, or re-run with --wait.");
        }
      }
    }
  } finally {
    await queue?.close();
    await redis?.quit();
    await handle.close();
  }
}

const isEntryPoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) {
  main().catch((err: unknown) => {
    console.error("Seed failed:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
