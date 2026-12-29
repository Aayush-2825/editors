import cors from "@fastify/cors";
import { paymentProvidersFromEnv, type PaymentProviders } from "@repo/billing";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import {
  AuthPolicyError,
  ENABLED_AUTH_PATHS,
  getConfiguredAuthMethods,
  INVITE_REQUIRED_MESSAGE,
  type AppAuth,
  type SendAuthEmailFn,
} from "@repo/auth";
import { loadShareTokens, type ShareTokens } from "@repo/commands";
import { InvalidCursorError, pingDatabase, type Database } from "@repo/db";
import { isInvitationOpenForEmail } from "@repo/db/lookups";
import type { AuthMethodsSummary } from "@repo/shared";
import { CANVAS_EVENTS_CHANNEL, CHAT_EVENTS_CHANNEL, WORKSPACE_EVENTS_CHANNEL } from "@repo/shared";
import { registerLiveBroadcast } from "./lib/live-broadcast.js";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import type { StorageClient } from "@repo/storage";
import type { Redis } from "ioredis";
import { isAllowedCorsOrigin, type DomainConfig } from "./lib/domain.js";
import { loggerOptions } from "./lib/request-log.js";
import { ApiHttpError } from "./lib/errors.js";
import { DomainError, domainErrorBody } from "./lib/domain-errors.js";
import { AuthzDeniedError } from "./middleware/authz.js";
import {
  AUTH_FLOW_RULES,
  authPathOf,
  createRateLimiter,
  rateLimited,
  readBodyEmail,
  type RateLimiter,
} from "./plugins/auth-rate-limit.js";
import {
  registerBetterAuthRoutes,
  type BetterAuthHandlerLike,
} from "./plugins/better-auth.js";
import { createBillingRoutes } from "./routes/billing.js";
import { createChatRoutes } from "./routes/chat.js";
import { createDashboardRoutes } from "./routes/dashboards.js";
import { createHierarchyRoutes } from "./routes/hierarchy.js";
import { createRecentlyDeletedRoutes } from "./routes/recently-deleted.js";
import { createGuideRoutes } from "./routes/guides.js";
import { createHealthRoutes } from "./routes/health.js";
import { createInvitationRoutes } from "./routes/invitations.js";
import { createLibraryRoutes } from "./routes/library.js";
import { createMeRoutes } from "./routes/me.js";
import { createInboxRoutes } from "./routes/inbox.js";
import { createNotificationRoutes } from "./routes/notifications.js";
import { createOnboardingRoutes } from "./routes/onboarding.js";
import { createPayoutRoutes } from "./routes/payouts.js";
import { createPlatformBillingRoutes } from "./routes/platform-billing.js";
import { createPlatformRoutes } from "./routes/platform.js";
import { createProjectFileRoutes } from "./routes/project-files.js";
import { createProjectFolderRoutes } from "./routes/project-folders.js";
import { createProjectRoutes } from "./routes/projects.js";
import { createProjectAccessRoutes } from "./routes/project-access.js";
import { createEditedRoutes } from "./routes/edited.js";
import { createRawRoutes } from "./routes/raw.js";
import { createReviewQueueRoutes } from "./routes/review-queue.js";
import { createReviewRoutes } from "./routes/reviews.js";
import { createLiveScripts, type LiveScripts } from "./lib/live-scripts.js";
import { createReferenceRoutes } from "./routes/references.js";
import { createScriptRoutes } from "./routes/scripts.js";
import { createStoryboardRoutes } from "./routes/storyboards.js";
import { createCanvasRoutes } from "./routes/canvas.js";
import { createSearchRoutes } from "./routes/search.js";
import { createShareLinkRoutes } from "./routes/share-links.js";
import type { SendGuestCode } from "./commands/guest-codes.js";
import { createTaskRoutes } from "./routes/tasks.js";
import { createUploadRoutes } from "./routes/uploads.js";
import { createVideoRoutes } from "./routes/videos.js";
import { createViewPreferenceRoutes } from "./routes/view-preferences.js";
import { createTeamDashboardRoutes } from "./routes/team-dashboard.js";
import { createHomeRoutes } from "./routes/home.js";
import { createWorkflowRoutes } from "./routes/workflow.js";
import { createWorkloadRoutes } from "./routes/workload.js";
import { createWorkspaceRoutes } from "./routes/workspace.js";
import type { VideoQueueHandle } from "./services/video-queue.js";
import {
  createWorkspaceSlugCache,
  type WorkspaceSlugCache,
} from "./services/workspace-cache.js";

export interface BuildApiServerDeps {
  db: Database;
  auth: AppAuth | (Pick<AppAuth, "api"> & BetterAuthHandlerLike);
  domainConfig: DomainConfig;
  sendEmail: SendAuthEmailFn;
  /** Mails a guest their code. Without it asking for one answers 503. */
  sendGuestCode?: SendGuestCode;
  /** Writes share link tokens. Defaults to `SHARE_LINK_TOKEN_KEYS`. */
  shareTokens?: ShareTokens;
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
  /** Signs billing webhooks; without one every delivery is refused. Defaults to `BILLING_WEBHOOK_SECRET`. */
  billingWebhookSecret?: string;
  /** Stripe and Razorpay. Defaults to those whose variables are set. */
  paymentProviders?: PaymentProviders;
  /** Proxy hops whose `X-Forwarded-For` is believed (Fastify `trustProxy`). Default: loopback only. */
  trustProxy?: string;
  authMethods?: AuthMethodsSummary;
  /** On in every environment but test. A stream takes the lines instead of stdout. */
  logger?: Parameters<typeof loggerOptions>[0];
  storage?: StorageClient;
  /** The server that holds the open scripts; by default asked over `redis`. */
  liveScripts?: LiveScripts;
  videoQueue?: VideoQueueHandle;
  publishChatEvent?: (event: import("@repo/shared").ChatServerEvent) => void | Promise<void>;
  /** Tests listen here; else it goes to Redis. */
  publishWorkspaceEvent?: (event: import("@repo/shared").WorkspaceEvent) => Promise<unknown>;
  /** Sees every route as it is registered; the tenant fuzz suite collects them. */
  onRoute?: (route: { method: string | string[]; url: string }) => void;
}

/** The invitation a sign-up names; taken off the body before Better Auth sees it. */
/** The invitation a sign-up names. Left in the body: Better Auth checks it again and removes it. */
function readInvitationId(request: FastifyRequest): string | null {
  const body = request.body;
  if (!body || typeof body !== "object") return null;
  const value = (body as Record<string, unknown>).invitationId;
  return typeof value === "string" && value.length > 0 && value.length <= 128 ? value : null;
}

/**
 * Mail-sending flows answer no faster than this, so a slow send (account
 * exists) and a quick return (no account) take the same time.
 */
const MAIL_FLOW_MIN_RESPONSE_MS = 400;
// Every flow that may send mail answers no sooner than this, sign-up
// included: a new account sends a verification email, an existing one does
// not, and the floor hides that difference.
const MAIL_FLOWS = new Set(
  Object.entries(AUTH_FLOW_RULES)
    .filter(([, rule]) => rule.email === "send")
    .map(([path]) => path),
);

export async function buildApiServer(
  deps: BuildApiServerDeps,
): Promise<FastifyInstance> {
  const app = Fastify({
    trustProxy: deps.trustProxy ?? "loopback",
    logger: loggerOptions(deps.logger ?? false),
  });

  if (deps.onRoute) app.addHook("onRoute", deps.onRoute);
  // Before the routes, so that it stands for all of them.
  registerLiveBroadcast(app, deps.publishWorkspaceEvent ?? (async (event) => deps.redis?.publish(WORKSPACE_EVENTS_CHANNEL, JSON.stringify(event))));

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  const workspaceCache =
    deps.workspaceCache ?? createWorkspaceSlugCache(deps.db, deps.redis);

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

  const shareTokens = deps.shareTokens ?? loadShareTokens();

  const limiter: RateLimiter = createRateLimiter({
    enabled: deps.authRateLimit ?? false,
    ...(deps.redis ? { redis: deps.redis } : {}),
    log: (message) => app.log.warn(message),
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof DomainError) {
      return reply.status(error.httpStatus).send(domainErrorBody(error));
    }

    if (error instanceof InvalidCursorError) {
      return reply.status(400).send({ code: "INVALID_CURSOR", message: error.message });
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
    enabledPaths: ENABLED_AUTH_PATHS,
    onBeforeAuthRequest: async (request) => {
      await limiter.checkAuthRequest(request);
      const authPath = authPathOf(request.url);
      if (request.method !== "POST" || !authPath?.startsWith("/sign-up/")) return;
      if (deps.allowPublicSignUp) return;
      const invitationId = readInvitationId(request);
      // Sign-up is bound to one invitation: its id and the address it was sent
      // to. Missing, unknown, mismatched, expired, cancelled and accepted all
      // get this same answer, so nothing about the address can be learned.
      const email = readBodyEmail(request);
      if (!email || !invitationId || !(await isInvitationOpenForEmail(deps.db, invitationId, email))) {
        throw new ApiHttpError(403, "INVITE_REQUIRED", INVITE_REQUIRED_MESSAGE);
      }
    },
    minimumResponseMs: (request) => {
      const authPath = authPathOf(request.url);
      return request.method === "POST" && authPath && MAIL_FLOWS.has(authPath) ? MAIL_FLOW_MIN_RESPONSE_MS : 0;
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

  const paymentProviders = deps.paymentProviders ?? paymentProvidersFromEnv(process.env);
  await app.register(
    createPlatformBillingRoutes({
      providers: paymentProviders,
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
      sendEmail: deps.sendEmail,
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
    createHierarchyRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
    }),
  );

  await app.register(createRecentlyDeletedRoutes({ db: deps.db, auth: deps.auth, domainConfig: deps.domainConfig }));

  await app.register(
    createProjectAccessRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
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
    createRawRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
      storage: deps.storage,
    }),
  );

  await app.register(
    createEditedRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
      storage: deps.storage,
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
      storage: deps.storage,
    }),
  );

  await app.register(
    createVideoRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
      storage: deps.storage,
      videoQueue: deps.videoQueue,
      redis: deps.redis,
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
    createReviewQueueRoutes({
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
      shareTokens,
    }),
  );

  await app.register(
    createShareLinkRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
      storage: deps.storage,
      sendGuestCode: deps.sendGuestCode,
      shareTokens,
      redis: deps.redis,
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
      shareTokens,
    }),
  );

  await app.register(createTeamDashboardRoutes({ db: deps.db, auth: deps.auth, domainConfig: deps.domainConfig }));

  await app.register(createHomeRoutes({ db: deps.db, auth: deps.auth, domainConfig: deps.domainConfig }));

  await app.register(createViewPreferenceRoutes({ db: deps.db, auth: deps.auth, domainConfig: deps.domainConfig }));

  await app.register(createInboxRoutes({ db: deps.db, auth: deps.auth, domainConfig: deps.domainConfig }));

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
      live: deps.liveScripts ?? createLiveScripts(deps.redis),
      storage: deps.storage,
    }),
  );

  await app.register(
    createCanvasRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
      ...(deps.storage ? { storage: deps.storage } : {}),
      publishChange: async (message) => {
        if (!deps.redis) return;
        await deps.redis.publish(CANVAS_EVENTS_CHANNEL, JSON.stringify(message));
      },
    }),
  );
  await app.register(createStoryboardRoutes({ db: deps.db, auth: deps.auth, domainConfig: deps.domainConfig, ...(deps.storage ? { storage: deps.storage } : {}) }));

  await app.register(
    createReferenceRoutes({ db: deps.db, auth: deps.auth, domainConfig: deps.domainConfig, ...(deps.storage ? { storage: deps.storage } : {}) }),
  );

  await app.register(
    createBillingRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
      webhookSecret: deps.billingWebhookSecret ?? process.env.BILLING_WEBHOOK_SECRET,
      providers: paymentProviders,
    }),
  );

  await app.register(
    createLibraryRoutes({
      db: deps.db,
      auth: deps.auth,
      domainConfig: deps.domainConfig,
      storage: deps.storage,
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
