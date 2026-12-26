import { authMethodsSummarySchema, type AuthMethodsSummary } from "@repo/shared";
import type { onRequestHookHandler } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { evaluateCaddyDomain, stripPort, type DomainConfig } from "../lib/domain.js";
import { internalOnly } from "../lib/internal-only.js";
import { rateLimited } from "../plugins/auth-rate-limit.js";

export interface HealthRoutesDeps {
  checkPostgres: () => Promise<void>;
  checkRedis: () => Promise<void>;
  domainConfig: DomainConfig;
  isWorkspaceSlugActive: (slug: string) => Promise<boolean>;
  authMethods?: AuthMethodsSummary;
}

/** The names a certificate can be for: no port, no wildcard. */
const HOSTNAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*\.?$/i;

const MAX_HOSTNAME_LENGTH = 253;
const isHostname = (domain: string) => domain.length <= MAX_HOSTNAME_LENGTH && HOSTNAME.test(domain);

/** Everything that is no name shares one count; the slash keeps it apart from the names. */
const NOT_A_NAME = "/invalid";
const nameAskedAbout = (query: unknown) => {
  const { domain } = query as { domain?: unknown };
  return typeof domain === "string" && isHostname(domain) ? stripPort(domain) : NOT_A_NAME;
};

const DEFAULT_AUTH_METHODS: AuthMethodsSummary = {
  emailPassword: true,
  magicLink: true,
  emailOtp: true,
  social: {
    google: false,
    github: false,
  },
};

export function createHealthRoutes(deps: HealthRoutesDeps): FastifyPluginAsyncZod {
  return async (app) => {
    app.get(
      "/health",
      {
        config: { rateLimit: false },
        schema: {
          response: {
            200: z.object({
              status: z.literal("ok"),
              service: z.literal("api"),
            }),
          },
        },
      },
      async () => ({
        status: "ok" as const,
        service: "api" as const,
      }),
    );

    app.get(
      "/ready",
      {
        config: { rateLimit: false },
        schema: {
          response: {
            200: z.object({
              status: z.literal("ok"),
              postgres: z.literal("ok"),
              redis: z.literal("ok"),
            }),
            503: z.object({
              status: z.literal("degraded"),
              postgres: z.enum(["ok", "error"]),
              redis: z.enum(["ok", "error"]),
            }),
          },
        },
      },
      async (_request, reply) => {
        const [pgOk, redisOk] = await Promise.all([
          deps
            .checkPostgres()
            .then(() => true)
            .catch(() => false),
          deps
            .checkRedis()
            .then(() => true)
            .catch(() => false),
        ]);

        if (pgOk && redisOk) {
          return {
            status: "ok" as const,
            postgres: "ok" as const,
            redis: "ok" as const,
          };
        }

        return reply.status(503).send({
          status: "degraded" as const,
          postgres: pgOk ? "ok" : "error",
          redis: redisOk ? "ok" : "error",
        });
      },
    );

    const countName = app.createRateLimit({
      max: 30,
      timeWindow: 60_000,
      keyGenerator: (request) => `allow-domain:${nameAskedAbout(request.query)}`,
    });
    /** Runs before the limit for all of them, so what it refuses is not taken from the other names. */
    const limitPerName: onRequestHookHandler = async (request) => {
      const count = await countName(request);
      if (!count.isAllowed && count.isExceeded) throw rateLimited(count.ttl / 1000);
    };

    app.get(
      "/internal/caddy/allow-domain",
      {
        onRequest: [internalOnly, limitPerName],
        // All of them come from the one proxy, which asks for a name it has no certificate for.
        config: { rateLimit: { max: 300, timeWindow: 60_000 } },
        schema: {
          querystring: z.object({
            domain: z.string().min(1).optional(),
          }),
          response: {
            200: z.object({
              allowed: z.literal(true),
              domain: z.string(),
              kind: z.enum(["control_plane", "tenant"]),
              slug: z.string().optional(),
            }),
            400: z.object({
              allowed: z.literal(false),
              domain: z.string(),
              reason: z.string(),
            }),
            403: z.object({
              allowed: z.literal(false),
              domain: z.string(),
              reason: z.string(),
            }),
          },
        },
      },
      async (request, reply) => {
        const domain = request.query.domain ?? "";
        if (!domain.trim()) {
          return reply.status(400).send({
            allowed: false as const,
            domain: "",
            reason: "missing_domain",
          });
        }
        if (!isHostname(domain)) {
          return reply.status(400).send({ allowed: false as const, domain: "", reason: "invalid_domain" });
        }

        const decision = await evaluateCaddyDomain(
          domain,
          deps.domainConfig,
          deps.isWorkspaceSlugActive,
        );

        if (!decision.allowed) {
          return reply.status(403).send(decision);
        }

        return decision;
      },
    );

    app.get(
      "/api/v1/auth/methods",
      {
        schema: {
          response: {
            200: authMethodsSummarySchema,
          },
        },
      },
      async () => deps.authMethods ?? DEFAULT_AUTH_METHODS,
    );
  };
}
