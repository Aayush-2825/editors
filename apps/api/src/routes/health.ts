import { authMethodsSummarySchema, type AuthMethodsSummary } from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { evaluateCaddyDomain, type DomainConfig } from "../lib/domain.js";

export interface HealthRoutesDeps {
  checkPostgres: () => Promise<void>;
  checkRedis: () => Promise<void>;
  domainConfig: DomainConfig;
  isWorkspaceSlugActive: (slug: string) => Promise<boolean>;
  authMethods?: AuthMethodsSummary;
}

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

    app.get(
      "/internal/caddy/allow-domain",
      {
        config: { rateLimit: false },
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
