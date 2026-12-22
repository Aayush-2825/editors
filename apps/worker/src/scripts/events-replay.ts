/**
 * `pnpm events:replay --consumer <inbox|email|realtime-access|transcode|preview> --from <ISO>
 *   [--to <ISO>] [--workspace <id|slug>] [--include-dead] [--dry-run]`
 *
 * Redelivers published outbox events to one consumer's queue (§6.5): events
 * published before the consumer existed, jobs that failed or were lost. The
 * logic is `replayEvents` in `@repo/events`; this only parses the command line
 * and connects Postgres and Redis.
 */
import { parseArgs } from "node:util";
import { createDb } from "@repo/db";
import { findWorkspaceBySlug } from "@repo/db/lookups";
import { listReplayCandidates, reviveDeadEvents } from "@repo/db/outbox";
import {
  CONSUMER_QUEUE_JOB_OPTIONS,
  EMAIL_QUEUE,
  INBOX_QUEUE,
  PREVIEW_QUEUE,
  REALTIME_ACCESS_QUEUE,
  replayEvents,
  TRANSCODE_QUEUE,
  type ReplayStore,
  type ReplaySummary,
} from "@repo/events";
import { Queue } from "bullmq";
import { Redis } from "ioredis";

export const REPLAY_CONSUMERS = {
  inbox: { queue: INBOX_QUEUE, processedBy: "inbox" },
  email: { queue: EMAIL_QUEUE, processedBy: "email" },
  "realtime-access": { queue: REALTIME_ACCESS_QUEUE, processedBy: undefined },
  transcode: { queue: TRANSCODE_QUEUE, processedBy: undefined },
  preview: { queue: PREVIEW_QUEUE, processedBy: undefined },
} as const;
export type ReplayConsumer = keyof typeof REPLAY_CONSUMERS;

export interface ReplayArgs {
  readonly consumer: ReplayConsumer;
  readonly from: Date;
  readonly to?: Date;
  readonly workspace?: string;
  readonly includeDead: boolean;
  readonly dryRun: boolean;
}

const USAGE =
  "Usage: pnpm events:replay --consumer <inbox|email|realtime-access|transcode|preview> --from <ISO date> [--to <ISO date>] [--workspace <id|slug>] [--include-dead] [--dry-run]";

export function parseReplayArgs(argv: readonly string[]): ReplayArgs {
  const { values } = parseArgs({
    // `pnpm events:replay -- --consumer x` forwards the separator; it is not an argument.
    args: argv[0] === "--" ? argv.slice(1) : [...argv],
    options: {
      consumer: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      workspace: { type: "string" },
      "include-dead": { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
    },
    strict: true,
  });
  const consumer = values.consumer;
  if (!consumer || !Object.hasOwn(REPLAY_CONSUMERS, consumer)) {
    throw new Error(`--consumer must be one of ${Object.keys(REPLAY_CONSUMERS).join(", ")}.\n${USAGE}`);
  }
  const date = (name: "from" | "to", raw: string | undefined) => {
    if (raw === undefined) return undefined;
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) throw new Error(`--${name} must be an ISO date, got "${raw}".\n${USAGE}`);
    return parsed;
  };
  const from = date("from", values.from);
  if (!from) throw new Error(`--from is required.\n${USAGE}`);
  const to = date("to", values.to);
  if (to && to < from) throw new Error(`--to is before --from.\n${USAGE}`);
  return {
    consumer: consumer as ReplayConsumer,
    from,
    to,
    workspace: values.workspace,
    includeDead: values["include-dead"] ?? false,
    dryRun: values["dry-run"] ?? false,
  };
}

export const databaseReplayStore = (db: Parameters<typeof listReplayCandidates>[0]): ReplayStore => ({
  candidates: (query) => listReplayCandidates(db, query),
  revive: (ids) => reviveDeadEvents(db, ids),
});

export function formatSummary(args: ReplayArgs, summary: ReplaySummary): string {
  const verb = summary.dryRun ? "would" : "did";
  return [
    `events:replay ${args.consumer} (${summary.dryRun ? "dry run" : "applied"}): ${summary.considered} candidate event(s)`,
    `  ${verb} retry ${summary.retried} failed job(s), re-add ${summary.readded}, revive ${summary.revived} dead event(s)`,
    `  left ${summary.inFlight} in flight; skipped ${summary.skippedLegacy} migrated legacy row(s) and ${summary.skippedPoison} poison event(s)`,
  ].join("\n");
}

export async function runReplay(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<ReplaySummary> {
  const args = parseReplayArgs(argv);
  const databaseUrl = env.DATABASE_URL;
  const redisUrl = env.REDIS_URL ?? "redis://localhost:6379";
  if (!databaseUrl) throw new Error("DATABASE_URL is not set.");

  const dbHandle = createDb(databaseUrl);
  const redis = new Redis(redisUrl, { maxRetriesPerRequest: null });
  try {
    let workspaceId = args.workspace;
    if (workspaceId) {
      const found = await findWorkspaceBySlug(dbHandle.db, workspaceId.toLowerCase());
      if (found) workspaceId = found.workspaceId;
    }
    const target = REPLAY_CONSUMERS[args.consumer];
    const queue = new Queue(target.queue, { connection: redis, defaultJobOptions: { ...CONSUMER_QUEUE_JOB_OPTIONS } });
    try {
      const summary = await replayEvents({
        store: databaseReplayStore(dbHandle.db),
        queue,
        queueName: target.queue,
        processedBy: target.processedBy,
        from: args.from,
        to: args.to,
        workspaceId,
        includeDead: args.includeDead,
        dryRun: args.dryRun,
      });
      console.log(formatSummary(args, summary));
      return summary;
    } finally {
      await queue.close();
    }
  } finally {
    await dbHandle.close();
    await redis.quit().catch(() => redis.disconnect());
  }
}
