import {
  createAuth,
  createRedisClient,
  getConfiguredAuthMethods,
  type AuthSocialProvidersConfig,
} from "@repo/auth";
import { createDb, sql } from "@repo/db";
import { createStorageClient } from "@repo/storage";
import { buildApiServer } from "./app.js";
import { loadApiEnv } from "./env.js";
import type { DomainConfig } from "./lib/domain.js";
import { createBullmqEmailQueue } from "./services/email-queue.js";
import { toAuthRedisAdapter } from "./services/redis-adapter.js";
import { createBullmqVideoQueue } from "./services/video-queue.js";
import { createWorkspaceSlugCache } from "./services/workspace-cache.js";

const env = loadApiEnv();

if (!env.betterAuthSecret || env.betterAuthSecret.length < 32) {
  throw new Error(
    "BETTER_AUTH_SECRET must be configured and at least 32 characters long.",
  );
}

const domainConfig: DomainConfig = {
  nodeEnv: env.nodeEnv,
  rootDomain: env.rootDomain,
  appDomain: env.appDomain,
  apiDomain: env.apiDomain,
  realtimeDomain: env.realtimeDomain,
  appUrl: env.appUrl,
  apiUrl: env.apiUrl,
};

const dbHandle = createDb(env.databaseUrl);
const redis = createRedisClient(env.redisUrl);
redis.on("error", (err) => {
  console.error("[api] Redis error:", err.message);
});

const workspaceCache = createWorkspaceSlugCache(dbHandle.db, redis);
const emailQueue = createBullmqEmailQueue(redis);
const videoQueue = createBullmqVideoQueue(redis);
const storage = createStorageClient({
  endpoint: env.s3Endpoint,
  region: env.s3Region,
  bucket: env.s3Bucket,
  accessKeyId: env.s3AccessKeyId,
  secretAccessKey: env.s3SecretAccessKey,
});

void storage
  .ensureBucketCors(
    env.nodeEnv === "production"
      ? [
          `https://${env.appDomain}`,
          `https://*.${env.rootDomain}`,
        ]
      : ["*"],
  )
  .then(() => {
    console.log(`[api] Storage bucket CORS configured (${env.s3Bucket})`);
  })
  .catch((err) => {
    console.warn(
      `[api] Could not configure storage bucket CORS (${env.s3Bucket}):`,
      err instanceof Error ? err.message : String(err),
    );
  });

const socialProviders: AuthSocialProvidersConfig = {
  ...(env.googleClientId && env.googleClientSecret
    ? {
        google: {
          clientId: env.googleClientId,
          clientSecret: env.googleClientSecret,
        },
      }
    : {}),
  ...(env.githubClientId && env.githubClientSecret
    ? {
        github: {
          clientId: env.githubClientId,
          clientSecret: env.githubClientSecret,
        },
      }
    : {}),
};

const authMethods = getConfiguredAuthMethods({ socialProviders });

const auth = createAuth({
  db: dbHandle.db,
  redis: toAuthRedisAdapter(redis),
  secret: env.betterAuthSecret,
  baseURL: env.betterAuthUrl,
  appURL: env.appUrl,
  rootDomain: env.rootDomain,
  appDomain: env.appDomain,
  realtimeDomain: env.realtimeDomain,
  nodeEnv: env.nodeEnv,
  sendEmail: emailQueue.sendEmail,
  isActiveWorkspaceSlug: workspaceCache.isActive,
  socialProviders,
});

const app = await buildApiServer({
  db: dbHandle.db,
  auth,
  redis,
  domainConfig,
  workspaceCache,
  sendEmail: emailQueue.sendEmail,
  authMethods,
  storage,
  videoQueue,
  cookieSecret: env.betterAuthSecret,
  checkPostgres: async () => {
    await dbHandle.db.execute(sql`SELECT 1`);
  },
  checkRedis: async () => {
    const pong = await redis.ping();
    if (pong !== "PONG") {
      throw new Error(`Unexpected Redis PING response: ${pong}`);
    }
  },
  rateLimitMax: env.rateLimitMax,
  rateLimitWindowMs: env.rateLimitWindowMs,
  logger: env.nodeEnv !== "test",
});

await app.listen({ host: env.host, port: env.port });
console.log(`API server listening on http://${env.host}:${env.port}`);

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log(`Received ${signal}, shutting down API server...`);

  try {
    await app.close();
  } catch (err) {
    console.error("[api] Error closing Fastify:", err);
  }

  try {
    await emailQueue.close();
  } catch (err) {
    console.error("[api] Error closing email queue:", err);
  }

  try {
    await videoQueue.close();
  } catch (err) {
    console.error("[api] Error closing video queue:", err);
  }

  try {
    await redis.quit();
  } catch {
    redis.disconnect();
  }

  try {
    await dbHandle.close();
  } catch (err) {
    console.error("[api] Error closing Postgres pool:", err);
  }

  process.exit(0);
}

process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
