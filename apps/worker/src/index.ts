import { paymentProvidersFromEnv, type SetupFeeStatus } from "@repo/billing";
import { loadShareTokens } from "@repo/commands";
import { createDb } from "@repo/db";
import { createStorageClient, type SignedUrlOptions } from "@repo/storage";
import { Redis } from "ioredis";
import { createGraceWorker, scheduleGraceCheck } from "./billing/grace-worker.js";
import { createPaymentCheckWorker, schedulePaymentCheck } from "./billing/payment-check-worker.js";
import { createStorageSnapshotWorker, scheduleStorageSnapshot } from "./billing/storage-snapshot-worker.js";
import { createSmtpTransport } from "./email/transport.js";
import { EMAIL_QUEUE_NAME } from "./email/types.js";
import { createEmailWorker, forgetFinishedMail } from "./email/worker.js";
import { createDigestWorker, scheduleDailyDigest } from "./digest/digest-worker.js";
import { loadWorkerEnv } from "./env.js";
import { createWorkerHealthServer } from "./health.js";
import { createScriptCommentsWorker, scheduleScriptComments } from "./conversions/script-comments.js";
import { finishWithin, reportWorkerErrors, SHUTDOWN_MS, sweepTranscodeTmp } from "./lifecycle.js";
import { createUploadJanitorWorker, reviveUploadCleanups, scheduleUploadJanitor } from "./uploads/upload-janitor.js";
import { createPurgeWorker, schedulePurge } from "./purge/purge-worker.js";
import { startWorkerOutboxRelay, TRANSCODE_QUEUE, watchOutbox } from "./outbox-relay.js";
import { createMediaSlot } from "./video/media-slot.js";
import { createPreviewWorker } from "./video/preview-worker.js";
import { createStoryboardImageWorker } from "./video/storyboard-image.js";
import { createStoryboardExportWorker } from "./video/storyboard-pdf.js";
import { createVideoTranscodeWorker, VIDEO_TRANSCODE_QUEUE_NAME } from "./video/video-worker.js";
import {
  createConsumerQueues,
  createConsumerWorkers,
  createEmailDeliver,
} from "./consumers/consumer-workers.js";
import { createEmailReconcileWorker, scheduleEmailReconcile } from "./consumers/email-reconcile.js";
import { PREVIEW_QUEUE, STORYBOARD_EXPORT_QUEUE, STORYBOARD_IMAGE_QUEUE } from "@repo/events";
import { Queue } from "bullmq";

export interface WorkerJobPreview {
  feeStatus: SetupFeeStatus;
  signedUrl: SignedUrlOptions;
}

const env = loadWorkerEnv();

const redis = new Redis(env.redisUrl, {
  maxRetriesPerRequest: null,
  enableReadyCheck: true,
});

redis.on("error", (err) => {
  console.error("[worker] Redis error:", err.message);
});

const mailTransport = createSmtpTransport(env);

void mailTransport
  .verify?.()
  .then(() => {
    console.log(`[worker] SMTP transport ready (${env.smtpHost}:${env.smtpPort})`);
  })
  .catch((err) => {
    console.error(
      `[worker] SMTP transport check failed (${env.smtpHost}:${env.smtpPort}):`,
      err instanceof Error ? err.message : String(err),
    );
  });

const dbHandle = createDb(env.databaseUrl);

const emailWorker = createEmailWorker({
  connection: redis,
  db: dbHandle.db,
  transport: mailTransport,
  fromAddress: env.emailFrom,
  concurrency: env.emailConcurrency,
});

const emailQueue = new Queue(EMAIL_QUEUE_NAME, { connection: redis });
void forgetFinishedMail(emailQueue)
  .catch((err: unknown) => console.error("[worker] Could not clear finished mail:", err instanceof Error ? err.message : String(err)))
  .finally(() => emailQueue.close());

const digestWorker = createDigestWorker({
  connection: redis,
  db: dbHandle.db,
  transport: mailTransport,
  fromAddress: env.emailFrom,
});

digestWorker.on("completed", (job, result) => {
  console.log(
    `[worker] Daily digest ${job.id ?? "unknown"} sent to ${result.emails} recipient(s)`,
  );
});

digestWorker.on("failed", (job, err) => {
  console.error(
    `[worker] Daily digest ${job?.id ?? "unknown"} failed: ${err.message}`,
  );
});

void scheduleDailyDigest(redis)
  .then(() => {
    console.log("[worker] Daily digest scheduled for 08:00 UTC");
  })
  .catch((err) => {
    console.error(
      "[worker] Could not schedule the daily digest:",
      err instanceof Error ? err.message : String(err),
    );
  });

const paymentProviders = paymentProvidersFromEnv(process.env);
const graceWorker = createGraceWorker({ connection: redis, db: dbHandle.db, pages: paymentProviders });

const paymentCheckWorker = createPaymentCheckWorker({ connection: redis, db: dbHandle.db, pages: paymentProviders });
paymentCheckWorker.on("failed", (job, err) => {
  console.error(`[worker] Provider check ${job?.id ?? "unknown"} failed: ${err.message}`);
});
void schedulePaymentCheck(redis).catch((err: unknown) => {
  console.error("[worker] Could not schedule the provider check:", err instanceof Error ? err.message : String(err));
});

graceWorker.on("completed", (job, { locked }) => {
  if (locked.length > 0) {
    console.log(`[worker] Grace check ${job.id ?? "unknown"} locked ${locked.length} workspace(s)`);
  }
});

graceWorker.on("failed", (job, err) => {
  console.error(`[worker] Grace check ${job?.id ?? "unknown"} failed: ${err.message}`);
});

void scheduleGraceCheck(redis)
  .then(() => {
    console.log("[worker] Billing grace check scheduled hourly");
  })
  .catch((err) => {
    console.error(
      "[worker] Could not schedule the billing grace check:",
      err instanceof Error ? err.message : String(err),
    );
  });

const storageSnapshotWorker = createStorageSnapshotWorker({ connection: redis, db: dbHandle.db });
storageSnapshotWorker.on("failed", (job, err) => {
  console.error(`[worker] Storage snapshot ${job?.id ?? "unknown"} failed: ${err.message}`);
});
void scheduleStorageSnapshot(redis).catch((err: unknown) => {
  console.error("[worker] Could not schedule the storage snapshot:", err instanceof Error ? err.message : String(err));
});

const storage = createStorageClient({
  endpoint: env.s3Endpoint,
  region: env.s3Region,
  bucket: env.s3Bucket,
  accessKeyId: env.s3AccessKeyId,
  secretAccessKey: env.s3SecretAccessKey,
});
const mediaSlot = createMediaSlot();
/** Ends the FFmpeg that runs, and gives its job back to the queue. */
const stopping = new AbortController();
void sweepTranscodeTmp(env.transcodeTmpDir).then((removed) => {
  if (removed > 0) console.log(`[worker] Removed ${removed} working folder(s) a crash left`);
});
const videoWorker = createVideoTranscodeWorker({
  connection: redis,
  db: dbHandle.db,
  storage,
  tmpRootDir: env.transcodeTmpDir,
  concurrency: 1,
  slot: mediaSlot,
  stopping: stopping.signal,
});

// A8: the outbox relay hands each event to the queues its type routes to (§6.4).
const mediaQueueOptions = {
  connection: redis,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 5_000 },
    removeOnComplete: 200,
    removeOnFail: 500,
  },
};
const transcodeQueue = new Queue(VIDEO_TRANSCODE_QUEUE_NAME, mediaQueueOptions);
const previewQueue = new Queue(PREVIEW_QUEUE, mediaQueueOptions);
const previewWorker = createPreviewWorker({
  connection: redis,
  db: dbHandle.db,
  storage,
  tmpRootDir: env.transcodeTmpDir,
  transcodeQueue,
  slot: mediaSlot,
  stopping: stopping.signal,
});
previewWorker.on("failed", (job, err) => {
  console.error(`[worker] Preview ${job?.id ?? "unknown"} failed: ${err.message}`);
});
const storyboardImageQueue = new Queue(STORYBOARD_IMAGE_QUEUE, mediaQueueOptions);
const storyboardExportQueue = new Queue(STORYBOARD_EXPORT_QUEUE, mediaQueueOptions);
const storyboardExportWorker = createStoryboardExportWorker({ connection: redis, db: dbHandle.db, storage, tmpRootDir: env.transcodeTmpDir });
storyboardExportWorker.on("failed", (job, err) => {
  console.error(`[worker] Storyboard export ${job?.id ?? "unknown"} failed: ${err.message}`);
});
const storyboardImageWorker = createStoryboardImageWorker({ connection: redis, db: dbHandle.db, storage, tmpRootDir: env.transcodeTmpDir });
storyboardImageWorker.on("failed", (job, err) => {
  console.error(`[worker] Storyboard image ${job?.id ?? "unknown"} failed: ${err.message}`);
});
const consumerQueues = createConsumerQueues(redis);
const consumerWorkers = createConsumerWorkers({
  connection: redis,
  db: dbHandle.db,
  redis,
  deliver: createEmailDeliver({
    db: dbHandle.db,
    transport: mailTransport,
    fromAddress: env.emailFrom,
    appUrl: env.appUrl,
    rootDomain: env.rootDomain,
    shareTokens: loadShareTokens(),
  }),
});
for (const worker of consumerWorkers) {
  worker.on("failed", (job, err) => {
    // BullMQ keeps the failed job; `pnpm events:replay` re-runs it once fixed.
    if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) {
      console.error(`[alert] [worker] ${worker.name} consumer gave up on ${job.id ?? "unknown"}: ${err.message}`);
    } else {
      console.error(`[worker] ${worker.name} consumer job ${job?.id ?? "unknown"} failed: ${err.message}`);
    }
  });
}
const emailReconcileWorker = createEmailReconcileWorker({ connection: redis, db: dbHandle.db });
void scheduleEmailReconcile(redis).catch((err: unknown) => {
  console.error("[worker] Could not schedule the email reconciliation:", err instanceof Error ? err.message : String(err));
});
const outboxRelay = startWorkerOutboxRelay({
  db: dbHandle.db,
  queues: { [TRANSCODE_QUEUE]: transcodeQueue, [PREVIEW_QUEUE]: previewQueue, [STORYBOARD_IMAGE_QUEUE]: storyboardImageQueue, [STORYBOARD_EXPORT_QUEUE]: storyboardExportQueue, ...consumerQueues },
});
const outboxWatch = watchOutbox(dbHandle.db);

const purgeWorker = createPurgeWorker({ connection: redis, db: dbHandle.db, storage });
purgeWorker.on("failed", (job, err) => {
  console.error(`[worker] Purge ${job?.id ?? "unknown"} failed: ${err.message}`);
});
void schedulePurge(redis).catch((err: unknown) => {
  console.error("[worker] Could not schedule the purge:", err instanceof Error ? err.message : String(err));
});

const janitorWorker = createUploadJanitorWorker({ connection: redis, db: dbHandle.db, storage });
janitorWorker.on("failed", (job, err) => {
  console.error(`[worker] Upload janitor ${job?.id ?? "unknown"} failed: ${err.message}`);
});
void reviveUploadCleanups(dbHandle.db)
  .then((revived) => {
    if (revived > 0) console.log(`[worker] ${revived} upload cleanup(s) that had been given up are tried again`);
  })
  .catch((err: unknown) => console.error("[worker] Could not revive upload cleanups:", err instanceof Error ? err.message : String(err)));
void scheduleUploadJanitor(redis).catch((err: unknown) => {
  console.error("[worker] Could not schedule the upload janitor:", err instanceof Error ? err.message : String(err));
});

const scriptCommentsWorker = createScriptCommentsWorker({ connection: redis, db: dbHandle.db });
scriptCommentsWorker.on("completed", (_job, { scripts, converted, resolved }) => {
  if (scripts > 0) console.log(`[worker] Moved ${converted} old comment(s) of ${scripts} script(s), ${resolved} resolved since`);
});
scriptCommentsWorker.on("failed", (job, err) => {
  console.error(`[worker] Script comments ${job?.id ?? "unknown"} failed: ${err.message}`);
});
void scheduleScriptComments(redis).catch((err: unknown) => {
  console.error("[worker] Could not schedule the script comments:", err instanceof Error ? err.message : String(err));
});

videoWorker.on("completed", (job, result) => {
  console.log(
    `[worker] Video transcode ${job.id ?? "unknown"} (${result.versionId}) ready`,
  );
});

videoWorker.on("failed", (job, err) => {
  console.error(
    `[worker] Video transcode ${job?.id ?? "unknown"} failed: ${err.message}`,
  );
});

emailWorker.on("completed", (job, result) => {
  console.log(`[worker] Email job ${job.id ?? "unknown"} (${result.type}) delivered`);
});

emailWorker.on("failed", (job, err) => {
  console.error(
    `[worker] Email job ${job?.id ?? "unknown"} failed: ${err.message}`,
  );
});

const workers = [
  emailWorker,
  digestWorker,
  graceWorker,
  paymentCheckWorker,
  storageSnapshotWorker,
  videoWorker,
  previewWorker,
  storyboardImageWorker,
  storyboardExportWorker,
  ...consumerWorkers,
  emailReconcileWorker,
  purgeWorker,
  janitorWorker,
  scriptCommentsWorker,
];
reportWorkerErrors(workers);

const healthServer = createWorkerHealthServer({
  getStatus: () => ({
    status: "ok",
    service: "worker",
    redisStatus: redis.status,
    emailWorkerRunning: emailWorker.isRunning(),
    outbox: outboxWatch.stats(),
  }),
});

healthServer.listen(env.healthPort, env.host, () => {
  console.log(`Worker health endpoint listening on http://${env.host}:${env.healthPort}`);
});

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log(`Received ${signal}, shutting down worker...`);

  stopping.abort();
  outboxWatch.stop();
  // Together, not one after another: each waits for the job it has. One that is not done in time is
  // cut off, as Docker would do two seconds later, and the next worker finds it stalled and runs it again.
  const isDone = await finishWithin(SHUTDOWN_MS, [
    ...workers.map((worker) => worker.close()),
    outboxRelay.stop().then(() => Promise.all([transcodeQueue, previewQueue, storyboardImageQueue, storyboardExportQueue, ...Object.values(consumerQueues)].map((queue) => queue.close()))),
  ]);
  if (!isDone) {
    console.error(`[worker] Some jobs were not done after ${SHUTDOWN_MS} ms; they run again after the restart`);
    process.exit(0);
  }

  mailTransport.close?.();

  try {
    await dbHandle.close();
  } catch {
    // ignore
  }

  try {
    await redis.quit();
  } catch {
    redis.disconnect();
  }

  healthServer.close(() => process.exit(0));
}

process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
