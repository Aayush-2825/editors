import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import {
  AuthPolicyError,
  getConfiguredAuthMethods,
  type AppAuth,
  type SendAuthEmailFn,
} from "@repo/auth";
import { pingDatabase, type Database } from "@repo/db";
import { findPendingInvitationByEmail } from "@repo/db/lookups";
import type { AuthMethodsSummary } from "@repo/shared";
import { CHAT_EVENTS_CHANNEL } from "@repo/shared";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import type { StorageClient } from "@repo/storage";
import type { Redis } from "ioredis";
import { isAllowedCorsOrigin, type DomainConfig } from "./lib/domain.js";
import { ApiHttpError } from "./lib/errors.js";
import { DomainError, domainErrorBody } from "./lib/domain-errors.js";
import { AuthzDeniedError } from "./middleware/authz.js";
import { createRateLimiter, rateLimited, type RateLimiter } from "./plugins/auth-rate-limit.js";
import {
  registerBetterAuthRoutes,
  type BetterAuthHandlerLike,
} from "./plugins/better-auth.js";
import { createBillingRoutes } from "./routes/billing.js";
import { createChatRoutes } from "./routes/chat.js";
import { createDashboardRoutes } from "./routes/dashboards.js";
import { createGuideRoutes } from "./routes/guides.js";
import { createHealthRoutes } from "./routes/health.js";
import { createInvitationRoutes } from "./routes/invitations.js";
import { createLibraryRoutes } from "./routes/library.js";
import { createMeRoutes } from "./routes/me.js";
import { createNotificationRoutes } from "./routes/notifications.js";
import { createOnboardingRoutes } from "./routes/onboarding.js";
import { createPayoutRoutes } from "./routes/payouts.js";
import { createPlatformBillingRoutes } from "./routes/platform-billing.js";
import { createPlatformRoutes } from "./routes/platform.js";
import { createProjectFileRoutes } from "./routes/project-files.js";
import { createProjectFolderRoutes } from "./routes/project-folders.js";
import { createProjectRoutes } from "./routes/projects.js";
import { createReviewRoutes } from "./routes/reviews.js";
import { createScriptRoutes } from "./routes/scripts.js";
import { createSearchRoutes } from "./routes/search.js";
import { createShareLinkRoutes } from "./routes/share-links.js";
import { createTaskRoutes } from "./routes/tasks.js";
import { createUploadRoutes } from "./routes/uploads.js";
import { createVideoRoutes } from "./routes/videos.js";
import { createWorkflowRoutes } from "./routes/workflow.js";
import { createWorkloadRoutes } from "./routes/workload.js";
import { createWorkspaceRoutes } from "./routes/workspace.js";
import type { VideoQueueHandle } from "./services/video-queue.js";
import { createNotificationService, type NotificationService } from "./services/notifications.js";
import {
  createWorkspaceSlugCache,
  type WorkspaceSlugCache,
} from "./services/workspace-cache.js";

export interface BuildApiServerDeps {
  db: Database;
  auth: AppAuth | (Pick<AppAuth, "api"> & BetterAuthHandlerLike);
  domainConfig: DomainConfig;
  sendEmail: SendAuthEmailFn;
  redis?: Redis;
  workspaceCache?: WorkspaceSlugCache;
  checkPostgres?: () => Promise<void>;
  checkRedis?: () => Promise<void>;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
  allowPublicSignUp?: boolean;
  /**
   * The A9 auth limiter (per IP and per email on every flow that sends mail or
   * checks a secret). `index.ts` turns it on from `AUTH_RATE_LIMIT`; test
   * servers leave it off unless a suite is about it.
   */
  authRateLimit?: boolean;
  /** Proxy hops whose `X-Forwarded-For` is believed (Fastify `trustProxy`). Default: loopback only. */
  trustProxy?: string;
  authMethods?: AuthMethodsSummary;
  logger?: boolean;
  storage?: StorageClient;
  videoQueue?: VideoQueueHandle;
  notificationService?: NotificationService;
  publishChatEvent?: (event: import("@repo/shared").ChatServerEvent) => void | Promise<void>;
  cookieSecret?: string;
  /** Sees every route as it is registered; the tenant fuzz suite collects them. */
  onRoute?: (route: { method: string | string[]; url: string }) => void;
}

function extractEmailFromSignUpBody(request: FastifyRequest): string | null {
  if (!request.body || typeof request.body !== "object") {
    return null;
  }
  const email = (request.body as Record<string, unknown>).email;
  return typeof email === "string" ? email.trim().toLowerCase() : null;
}

export async function buildApiServer(
  deps: BuildApiServerDeps,
): Promise<FastifyInstance> {
  const app = Fastify({
    trustProxy: deps.trustProxy ?? "loopback",
    logger: deps.logger ?? false,
  });

  if (deps.onRoute) app.addHook("onRoute", deps.onRoute);

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  const workspaceCache =
    deps.workspaceCache ?? createWorkspaceSlugCache(deps.db, deps.redis);

  const notificationService =
    deps.notificationService ??
    createNotificationService({
      db: deps.db,
      redis: deps.redis,
    });

  await app.register(helmet, {
    contentSecurityPolicy: false,
  });

  await app.register(cors, {
    credentials: true,
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "X-Requested-With",
      "X-Workspace-Slug",
      "Idempotency-Key",
    ],
    origin: (origin, callback) => {
      void isAllowedCorsOrigin(
        origin,
        deps.domainConfig,
        workspaceCache.isActive,
      )
        .then((allowed) => callback(null, allowed))
        .catch((err) =>
          callback(err instanceof Error ? err : new Error(String(err)), false),
        );
    },
  });

  await app.register(rateLimit, {
    global: true,
    max: deps.rateLimitMax ?? 120,
    timeWindow: deps.rateLimitWindowMs ?? 60_000,
    skipOnError: true,
    ...(deps.redis ? { redis: deps.redis } : {}),
    // Every limiter answers the same 429 (`RATE_LIMITED` + `Retry-After`).
    errorResponseBuilder: (_request, context) => rateLimited(context.ttl / 1000),
  });

  const limiter: RateLimiter = createRateLimiter({
    enabled: deps.authRateLimit ?? false,
    ...(deps.redis ? { redis: deps.redis } : {}),
    log: (message) => app.log.warn(message),
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof DomainError) {
      return reply.status(error.httpStatus).send(domainErrorBody(error));
    }

    if (error instanceof AuthzDeniedError) {
      return reply.status(error.statusCode).send({
        code: error.code,
        message: error.message,
        reason: error.reason,
      });
    }

    if (error instanceof ApiHttpError && error.headers) reply.headers(error.headers);

    if (error instanceof AuthPolicyError || error instanceof ApiHttpError) {
      return reply.status(error.statusCode).send({
        code: error.code,
        message: error.message,
      });
    }

    if (hasZodFastifySchemaValidationErrors(error)) {
      return reply.status(400).send({
        code: "VALIDATION_ERROR",
        message: "Request validation failed.",
        issues: error.validation,
      });
    }

    const statusCode =
      typeof (error as { statusCode?: unknown }).statusCode === "number"
        ? (error as { statusCode: number }).statusCode
        : 500;

    return reply.status(statusCode).send({
      code: statusCode >= 500 ? "INTERNAL_SERVER_ERROR" : "REQUEST_ERROR",
      message:
        statusCode >= 500
          ? "An unexpected error occurred."
          : error instanceof Error
            ? error.message
            : "Request failed.",
    });
  });

  const checkPostgres =
    deps.checkPostgres ??
    (async () => {
      await pingDatabase(deps.db);
    });

  const checkRedis =
    deps.checkRedis ??
    (async () => {
      if (!deps.redis) {
        throw new Error("Redis client not configured");
      }
      const pong = await deps.redis.ping();
      if (pong !== "PONG") {
        throw new Error(`Unexpected Redis ping response: ${pong}`);
      }
    });

  await app.register(
    createHealthRoutes({
      checkPostgres,
      checkRedis,
      domainConfig: deps.domainConfig,
      isWorkspaceSlugActive: workspaceCache.isActive,
      authMethods: deps.authMethods ?? getConfiguredAuthMethods(),
    }),
  );

  registerBetterAuthRoutes(app, {
    auth: deps.auth,
    basePath: "/api/auth",
    onBeforeAuthRequest: async (request, reply) => {
      await limiter.checkAuthRequest(request);
      if (
        !deps.allowPublicSignUp &&
        request.method === "POST" &&
        request.url.startsWith("/api/auth/sign-up/")
      ) {
        const email = extractEmailFromSignUpBody(request);
        if (!email) {
          await reply.status(403).send({
            code: "INVITE_REQUIRED",
            message: "Public registration is disabled. Use a workspace invitation.",
          });
          return;
        }

        const pendingInvite = await findPendingInvitationByEmail(deps.db, email);

        if (!pendingInvite) {
          await reply.status(403).send({
            code: "INVITE_REQUIRED",
            message: "Public registration is disabled. Use a workspace invitation.",
          });
        }
      }
    },
  });

  await app.register(
    createPlatformRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
      workspaceCache,
      sendEmail: deps.sendEmail,
    }),
  );

  await app.register(
    createPlatformBillingRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
      notificationService,
    }),
  );

  await app.register(
    createInvitationRoutes({
      db: deps.db,
      auth: deps.auth,
    }),
  );

  await app.register(
    createWorkspaceRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
      sendEmail: deps.sendEmail,
      storage: deps.storage,
      redis: deps.redis,
    }),
  );

  await app.register(
    createMeRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
      redis: deps.redis,
    }),
  );

  await app.register(
    createProjectRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
      redis: deps.redis,
    }),
  );

  await app.register(
    createProjectFolderRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
      redis: deps.redis,
    }),
  );

  await app.register(
    createProjectFileRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
      storage: deps.storage,
    }),
  );

  await app.register(
    createWorkflowRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
    }),
  );

  await app.register(
    createTaskRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
      notificationService,
    }),
  );

  await app.register(
    createVideoRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
      storage: deps.storage,
      videoQueue: deps.videoQueue,
      notificationService,
    }),
  );

  await app.register(
    createUploadRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
      storage: deps.storage,
    }),
  );

  await app.register(
    createReviewRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
    }),
  );

  await app.register(
    createShareLinkRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
      storage: deps.storage,
      cookieSecret:
        deps.cookieSecret ??
        process.env.BETTER_AUTH_SECRET ??
        "dev-guest-cookie-secret-change-me",
    }),
  );

  await app.register(
    createWorkloadRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
    }),
  );

  await app.register(
    createPayoutRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
    }),
  );

  await app.register(
    createDashboardRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
    }),
  );

  await app.register(
    createChatRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
      publishChatEvent: deps.publishChatEvent ?? (async (event) => {
        if (!deps.redis) return;
        await deps.redis.publish(CHAT_EVENTS_CHANNEL, JSON.stringify(event));
      }),
      notificationService,
    }),
  );

  await app.register(
    createOnboardingRoutes({
      db: deps.db,
      auth: deps.auth,
      limiter,
    }),
  );

  await app.register(
    createNotificationRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
    }),
  );

  await app.register(
    createSearchRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
    }),
  );

  await app.register(
    createScriptRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
    }),
  );

  await app.register(
    createBillingRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
      notificationService,
    }),
  );

  await app.register(
    createLibraryRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
    }),
  );

  await app.register(
    createGuideRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
    }),
  );

  return app;
}
