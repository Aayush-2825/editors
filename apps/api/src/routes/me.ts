import { randomBytes } from "node:crypto";
import type { AppAuth } from "@repo/auth";
import {
  anonymizeUserPii,
  consentRecords,
  desc,
  eq,
  exportUserGdprData,
  generateId,
  writeAuditLog,
  type Database,
  createRepository,
  workspaceMembers,
} from "@repo/db";
import { createGlobalRepo } from "@repo/db/global";
import { findWorkspaceBySlug, listMembershipsForUser } from "@repo/db/lookups";
import { consentRecordSchema, safeRedirectPath } from "@repo/shared";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod, ZodTypeProvider } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import { z } from "zod";
import {
  isAllowedCorsOrigin,
  workspaceSlugOfHost,
  type DomainConfig,
} from "../lib/domain.js";
import { AccessChanges, currentEpoch } from "../commands/access-changes.js";
import { reviewSeats } from "../commands/reviews.js";
import { ApiHttpError } from "../lib/errors.js";
import {
  getClientIp,
  getUserAgent,
  requireAuthenticatedActor,
} from "../middleware/auth-tenant.js";

export interface MeRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  redis?: Redis;
}

const originHost = (origin: string | undefined) => (origin && URL.canParse(origin) ? new URL(origin).host : undefined);

export function createMeRoutes(deps: MeRoutesDeps): FastifyPluginAsyncZod {
  const repository = createRepository(deps.db);
  const globalRepo = createGlobalRepo(deps.db);

  return async (app) => {
    app.get("/api/v1/me", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);

      const memberships = await listMembershipsForUser(deps.db, actor.userId);

      const consents = await globalRepo
        .select()
        .from(consentRecords)
        .where(eq(consentRecords.userId, actor.userId))
        .orderBy(desc(consentRecords.recordedAt));

      return {
        user: {
          id: actor.userId,
          email: actor.email,
          emailVerified: actor.emailVerified,
          name: actor.name,
          isPlatformAdmin: actor.isPlatformAdmin,
          twoFactorEnabled: actor.twoFactorEnabled,
        },
        memberships,
        consents,
      };
    });

    app.post("/api/v1/me/export", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      const payload = await exportUserGdprData(deps.db, actor.userId);
      if (!payload) {
        throw new ApiHttpError(404, "USER_NOT_FOUND", "User record not found.");
      }

      await writeAuditLog(globalRepo, {
        actorUserId: actor.userId,
        action: "user.gdpr_exported",
        targetType: "user",
        targetId: actor.userId,
        ipAddress: getClientIp(request),
        userAgent: getUserAgent(request),
      });

      return payload;
    });

    app.delete("/api/v1/me", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);

      const ownedMemberships = (await listMembershipsForUser(deps.db, actor.userId)).filter(
        (membership) => membership.role === "agency_owner",
      );

      for (const owned of ownedMemberships) {
        const allMembers = await repository
          .systemScope(owned.workspaceId, "check owners before account deletion")
          .select({
            id: workspaceMembers.id,
            userId: workspaceMembers.userId,
            role: workspaceMembers.role,
          })
          .from(workspaceMembers);

        const otherOwners = allMembers.filter(
          (m) => m.role === "agency_owner" && m.userId !== actor.userId,
        );
        const otherMembers = allMembers.filter((m) => m.userId !== actor.userId);

        if (otherOwners.length === 0 && otherMembers.length > 0) {
          throw new ApiHttpError(
            409,
            "SOLE_OWNER_MUST_TRANSFER",
            `Transfer agency_owner role in workspace "${owned.workspaceSlug}" before deleting your account.`,
          );
        }
      }

      // Anonymise first, then close the seats: a request that seated them before the
      // anonymisation committed is waited for (it holds their `users` row), and one that
      // starts after it is refused (a deleted account cannot hold a seat). Reconciling
      // first would leave a window for a pending seat on a deleted account.
      const audit = { actorUserId: actor.userId, ipAddress: getClientIp(request), userAgent: getUserAgent(request) };
      const memberships = await listMembershipsForUser(deps.db, actor.userId);
      const result = await anonymizeUserPii(deps.db, actor.userId, {
        ipAddress: getClientIp(request),
        userAgent: getUserAgent(request),
      });
      const access = new AccessChanges();
      for (const membership of memberships) {
        await repository
          .systemScope(membership.workspaceId, "close review seats after account deletion")
          .transaction(async (tx) => {
            await reviewSeats.reconcile(tx, { userIds: [actor.userId], cause: "member_removed", audit, gone: true });
            await access.record(tx, {
              memberId: membership.id,
              userId: actor.userId,
              change: "removed",
              epoch: (await currentEpoch(tx, membership.id)) + 1,
              actorUserId: actor.userId,
            });
          });
      }
      await access.publish(deps.redis);

      return result;
    });

    app.get("/api/v1/me/consents", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);

      const consents = await globalRepo
        .select()
        .from(consentRecords)
        .where(eq(consentRecords.userId, actor.userId))
        .orderBy(desc(consentRecords.recordedAt));

      return { consents };
    });

    const handleRecordConsent = async (
      request: Parameters<typeof requireAuthenticatedActor>[2] & {
        body: {
          consentType:
            | "terms_of_service"
            | "privacy_policy"
            | "dpdp_processing"
            | "marketing_email"
            | "reply_notifications";
          granted: boolean;
          policyVersion: string;
        };
      },
    ) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      const slugCandidate =
        (typeof request.headers["x-workspace-slug"] === "string"
          ? request.headers["x-workspace-slug"].trim().toLowerCase()
          : null) ??
        workspaceSlugOfHost(request.headers.host, deps.domainConfig) ??
        workspaceSlugOfHost(originHost(request.headers.origin), deps.domainConfig);

      // Somebody else's workspace and one that does not exist are the same answer, and neither is written to.
      const memberships = slugCandidate ? await listMembershipsForUser(deps.db, actor.userId) : [];
      const workspaceId = memberships.find((member) => member.workspaceSlug === slugCandidate)?.workspaceId ?? null;
      if (slugCandidate && !workspaceId) {
        throw new ApiHttpError(403, "FORBIDDEN", "You do not have access to this workspace.");
      }

      const ipAddress = getClientIp(request);
      const userAgent = getUserAgent(request);

      const [record] = await globalRepo
        .insert(consentRecords)
        .values({
          id: generateId(),
          userId: actor.userId,
          workspaceId,
          consentType: request.body.consentType,
          granted: request.body.granted,
          policyVersion: request.body.policyVersion,
          ipAddress,
          userAgent,
        })
        .returning();

      await writeAuditLog(globalRepo, {
        workspaceId,
        actorUserId: actor.userId,
        action: "user.consent_recorded",
        targetType: "consent_record",
        targetId: record?.id ?? null,
        ipAddress,
        userAgent,
        metadata: {
          consentType: request.body.consentType,
          granted: request.body.granted,
          policyVersion: request.body.policyVersion,
        },
      });

      return record;
    };

    app.post(
      "/api/v1/me/consents",
      {
        schema: {
          body: consentRecordSchema,
        },
      },
      async (request, reply) => {
        const record = await handleRecordConsent(request);
        return reply.status(201).send({ consent: record });
      },
    );

    app.post(
      "/api/v1/me/consent",
      {
        schema: {
          body: consentRecordSchema,
        },
      },
      async (request, reply) => {
        const record = await handleRecordConsent(request);
        return reply.status(201).send({ consent: record });
      },
    );

    const memoryHandoffs = new Map<string, { payload: string; expiresAt: number }>();

    app.post(
      "/api/v1/auth/handoff",
      {
        schema: {
          body: z.object({
            targetSlug: z.string().min(1).max(64),
            redirectPath: z.string().max(256).optional(),
          }),
        },
      },
      async (request) => {
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const targetSlug = request.body.targetSlug.trim().toLowerCase();
        const ws = await findWorkspaceBySlug(deps.db, targetSlug);
        if (!ws) {
          throw new ApiHttpError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
        }

        const [member] = await repository
          .systemScope(ws.workspaceId, "check membership for session handoff")
          .select({ id: workspaceMembers.id })
          .from(workspaceMembers)
          .where(
            eq(workspaceMembers.userId, actor.userId),
          )
          .limit(1);
        if (!member) {
          throw new ApiHttpError(403, "FORBIDDEN", "Not a member of this workspace.");
        }

        const rawCookie = request.headers.cookie ?? "";
        const cookiePairs = rawCookie
          .split(";")
          .map((part) => part.trim())
          .filter((part) => {
            const eqIdx = part.indexOf("=");
            if (eqIdx <= 0) return false;
            const name = part.slice(0, eqIdx).trim();
            return (
              name === "better-auth.session_token" ||
              name === "better-auth.session_data" ||
              name === "__Secure-better-auth.session_token" ||
              name === "__Secure-better-auth.session_data"
            );
          });

        if (cookiePairs.length === 0) {
          throw new ApiHttpError(401, "SESSION_COOKIE_MISSING", "Session cookie required for handoff.");
        }

        const token = randomBytes(24).toString("hex");
        const payload = JSON.stringify({
          cookiePairs,
          targetSlug,
          redirectPath: safeRedirectPath(request.body.redirectPath) ?? "/",
          userId: actor.userId,
        });

        if (deps.redis) {
          await deps.redis.set(`auth:handoff:${token}`, payload, "EX", 60);
        } else {
          memoryHandoffs.set(token, { payload, expiresAt: Date.now() + 60_000 });
        }

        return { token, targetSlug };
      },
    );

    // Sent by a form on the page somebody leaves, since only an answer to the browser itself can
    // set a cookie for another host. Forms are read in this scope alone: a page anywhere can send
    // one without asking first, which JSON cannot.
    await app.register(async (form) => {
      form.addContentTypeParser(
        "application/x-www-form-urlencoded",
        { parseAs: "string", bodyLimit: 1024 },
        (_request, body, done) => done(null, Object.fromEntries(new URLSearchParams(body.toString()))),
      );
      form.withTypeProvider<ZodTypeProvider>().post(
        "/api/v1/auth/handoff/consume",
        {
          // A public lookup by secret id or token (A9): 30 per minute per IP.
          config: { rateLimit: { max: 30, timeWindow: 60_000 } },
          schema: { body: z.object({ token: z.string().min(10).max(128) }) },
        },
        consumeHandoff,
      );
    });

    async function consumeHandoff(request: FastifyRequest<{ Body: { token: string } }>, reply: FastifyReply) {
      // Without this a page anywhere could sign its visitor in to an account of its own choosing.
      // Any workspace will do, a suspended one too: people switch away from it.
      const { origin } = request.headers;
      const isOurs =
        typeof origin === "string" &&
        (await isAllowedCorsOrigin(origin, deps.domainConfig, async (slug) => (await findWorkspaceBySlug(deps.db, slug)) !== null));
      if (!isOurs) {
        throw new ApiHttpError(403, "HANDOFF_ORIGIN_REFUSED", "A session is handed over by our own pages only.");
      }

      const { token } = request.body;
      let rawPayload: string | null = null;
      if (deps.redis) {
        // Read and delete in one step: two concurrent consumes cannot both win.
        rawPayload = await deps.redis.getdel(`auth:handoff:${token}`);
      } else {
        const entry = memoryHandoffs.get(token);
        memoryHandoffs.delete(token);
        if (entry && entry.expiresAt > Date.now()) rawPayload = entry.payload;
      }
      if (!rawPayload) {
        throw new ApiHttpError(401, "HANDOFF_EXPIRED", "Session handoff expired or already used.");
      }
      const parsed = JSON.parse(rawPayload) as { cookiePairs: string[]; targetSlug: string; redirectPath: string };

      const forwardedHost = request.headers["x-forwarded-host"];
      const host = (typeof forwardedHost === "string" ? forwardedHost.split(",")[0]?.trim() : undefined) ?? request.headers.host;
      // A host that is no workspace's is refused like the wrong one: the session is for one host.
      if (workspaceSlugOfHost(host, deps.domainConfig) !== parsed.targetSlug) {
        throw new ApiHttpError(403, "HANDOFF_HOST_MISMATCH", "Handoff token does not match workspace host.");
      }

      const forwardedProto = request.headers["x-forwarded-proto"];
      const isHttps =
        (typeof forwardedProto === "string" && forwardedProto.split(",")[0]?.trim() === "https") || request.protocol === "https";
      reply.header(
        "set-cookie",
        parsed.cookiePairs.map((pair) => `${pair}; Path=/; HttpOnly; SameSite=Lax${isHttps ? "; Secure" : ""}`),
      );
      return reply
        .status(303)
        .header("cache-control", "no-store")
        .header("location", safeRedirectPath(parsed.redirectPath) ?? "/")
        .send();
    }
  };
}
