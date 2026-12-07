import type { AppAuth } from "@repo/auth";
import {
  and,
  anonymizeUserPii,
  consentRecords,
  desc,
  eq,
  exportUserGdprData,
  generateId,
  getWorkspaceBySlug,
  workspaceMembers,
  workspaces,
  writeAuditLog,
  type Database,
} from "@repo/db";
import { consentRecordSchema } from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import {
  extractTenantSlugFromHost,
  extractTenantSlugFromOrigin,
  type DomainConfig,
} from "../lib/domain.js";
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
}

export function createMeRoutes(deps: MeRoutesDeps): FastifyPluginAsyncZod {
  return async (app) => {
    app.get("/api/v1/me", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);

      const memberships = await deps.db
        .select({
          id: workspaceMembers.id,
          workspaceId: workspaceMembers.workspaceId,
          workspaceName: workspaces.name,
          workspaceSlug: workspaces.slug,
          workspaceStatus: workspaces.status,
          role: workspaceMembers.role,
          employmentType: workspaceMembers.employmentType,
          clientId: workspaceMembers.clientId,
          createdAt: workspaceMembers.createdAt,
        })
        .from(workspaceMembers)
        .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
        .where(eq(workspaceMembers.userId, actor.userId));

      const consents = await deps.db
        .select()
        .from(consentRecords)
        .where(eq(consentRecords.userId, actor.userId))
        .orderBy(desc(consentRecords.recordedAt));

      return {
        user: {
          id: actor.userId,
          email: actor.email,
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

      await writeAuditLog(deps.db, {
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

      const ownedMemberships = await deps.db
        .select({
          workspaceId: workspaceMembers.workspaceId,
          workspaceSlug: workspaces.slug,
        })
        .from(workspaceMembers)
        .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
        .where(
          and(
            eq(workspaceMembers.userId, actor.userId),
            eq(workspaceMembers.role, "agency_owner"),
          ),
        );

      for (const owned of ownedMemberships) {
        const allMembers = await deps.db
          .select({
            id: workspaceMembers.id,
            userId: workspaceMembers.userId,
            role: workspaceMembers.role,
          })
          .from(workspaceMembers)
          .where(eq(workspaceMembers.workspaceId, owned.workspaceId));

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

      const result = await anonymizeUserPii(deps.db, actor.userId, {
        ipAddress: getClientIp(request),
        userAgent: getUserAgent(request),
      });

      return result;
    });

    app.get("/api/v1/me/consents", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);

      const consents = await deps.db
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
        extractTenantSlugFromHost(request.headers.host, deps.domainConfig.rootDomain) ??
        extractTenantSlugFromOrigin(
          typeof request.headers.origin === "string"
            ? request.headers.origin
            : undefined,
          deps.domainConfig.rootDomain,
        );

      let workspaceId: string | null = null;
      if (slugCandidate) {
        const ws = await getWorkspaceBySlug(deps.db, slugCandidate);
        workspaceId = ws?.id ?? null;
      }

      const ipAddress = getClientIp(request);
      const userAgent = getUserAgent(request);

      const [record] = await deps.db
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

      await writeAuditLog(deps.db, {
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
  };
}
