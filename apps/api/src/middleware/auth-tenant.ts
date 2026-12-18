import type { AppAuth } from "@repo/auth";
import { eq, users, type Database, type TenantContext } from "@repo/db";
import { createGlobalRepo } from "@repo/db/global";
import { findWorkspaceBySlug, resolveTenantContext } from "@repo/db/lookups";
import type { FastifyRequest } from "fastify";
import {
  extractTenantSlugFromHost,
  extractTenantSlugFromOrigin,
  type DomainConfig,
} from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";

export interface AuthenticatedActor {
  userId: string;
  email: string;
  emailVerified: boolean;
  name: string;
  isPlatformAdmin: boolean;
  twoFactorEnabled: boolean;
  sessionId: string;
  sessionActiveOrganizationId: string | null;
}

export function buildHeadersFromRequest(request: FastifyRequest): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(request.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        headers.append(key, item);
      }
    } else {
      headers.set(key, String(value));
    }
  }
  return headers;
}

/**
 * The client address for audit rows: the one Fastify resolved through the
 * trusted proxy hops (`trustProxy`), never the raw X-Forwarded-For, whose
 * first entry the client writes itself (A9 review G).
 */
export function getClientIp(request: FastifyRequest): string | null {
  return request.ip || null;
}

export function getUserAgent(request: FastifyRequest): string | null {
  const ua = request.headers["user-agent"];
  return typeof ua === "string" ? ua : null;
}

export async function requireAuthenticatedActor(
  auth: Pick<AppAuth, "api">,
  db: Database,
  request: FastifyRequest,
): Promise<AuthenticatedActor> {
  const sessionResult = await auth.api.getSession({
    headers: buildHeadersFromRequest(request),
  });

  if (!sessionResult?.user?.id || !sessionResult.session?.id) {
    throw new ApiHttpError(401, "UNAUTHORIZED", "Authentication required.");
  }

  const [userRow] = await createGlobalRepo(db)
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      isPlatformAdmin: users.isPlatformAdmin,
      twoFactorEnabled: users.twoFactorEnabled,
      deletedAt: users.deletedAt,
      emailVerified: users.emailVerified,
    })
    .from(users)
    .where(eq(users.id, sessionResult.user.id))
    .limit(1);

  if (!userRow || userRow.deletedAt !== null) {
    throw new ApiHttpError(401, "UNAUTHORIZED", "Session user is no longer active.");
  }

  const sessionRecord = sessionResult.session as Record<string, unknown>;
  const activeOrgId =
    typeof sessionRecord.activeOrganizationId === "string"
      ? sessionRecord.activeOrganizationId
      : null;

  return {
    userId: userRow.id,
    email: userRow.email,
    emailVerified: userRow.emailVerified,
    name: userRow.name,
    isPlatformAdmin: userRow.isPlatformAdmin,
    twoFactorEnabled: userRow.twoFactorEnabled,
    sessionId: sessionResult.session.id,
    sessionActiveOrganizationId: activeOrgId,
  };
}

/**
 * Resolves the target workspace slug strictly from request Host, Origin, `X-Workspace-Slug` header,
 * or explicit route param. Rejects any cross-subdomain/header mismatch with 403 TENANT_MISMATCH.
 * Never trusts `session.activeOrganizationId` to select or cross-authorize a workspace.
 */
export function resolveRequestedSlug(
  request: FastifyRequest,
  domainConfig: DomainConfig,
  paramSlug?: string,
): string {
  const forwardedHost =
    typeof request.headers["x-forwarded-host"] === "string"
      ? request.headers["x-forwarded-host"].split(",")[0]?.trim()
      : undefined;
  const hostHeader = forwardedHost ?? request.headers.host;

  const hostSlug = extractTenantSlugFromHost(hostHeader, domainConfig.rootDomain);
  const originHeader =
    typeof request.headers.origin === "string" ? request.headers.origin : undefined;
  const originSlug = extractTenantSlugFromOrigin(originHeader, domainConfig.rootDomain);

  const rawHeaderSlug = request.headers["x-workspace-slug"];
  const headerSlug =
    typeof rawHeaderSlug === "string" && rawHeaderSlug.trim().length > 0
      ? rawHeaderSlug.trim().toLowerCase()
      : null;

  const normalizedParamSlug =
    typeof paramSlug === "string" && paramSlug.trim().length > 0
      ? paramSlug.trim().toLowerCase()
      : null;

  const candidates = [hostSlug, originSlug, headerSlug, normalizedParamSlug].filter(
    (value): value is string => value !== null,
  );

  const unique = new Set(candidates);
  if (unique.size > 1) {
    throw new ApiHttpError(
      403,
      "TENANT_MISMATCH",
      "Tenant subdomain and workspace header/parameter do not match.",
    );
  }

  const resolved = candidates[0];
  if (!resolved) {
    throw new ApiHttpError(
      400,
      "WORKSPACE_SLUG_REQUIRED",
      "Workspace slug must be provided via subdomain or X-Workspace-Slug header.",
    );
  }

  return resolved;
}

export async function resolveVerifiedTenantContext(
  db: Database,
  request: FastifyRequest,
  actor: AuthenticatedActor,
  domainConfig: DomainConfig,
  paramSlug?: string,
): Promise<TenantContext> {
  const slug = resolveRequestedSlug(request, domainConfig, paramSlug);
  const workspace = await findWorkspaceBySlug(db, slug);

  if (!workspace) {
    throw new ApiHttpError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
  }

  if (workspace.status === "suspended") {
    throw new ApiHttpError(403, "WORKSPACE_SUSPENDED", "Workspace is suspended.");
  }

  const context = await resolveTenantContext(db, {
    userId: actor.userId,
    workspaceSlug: slug,
  });

  if (!context) {
    throw new ApiHttpError(
      403,
      "FORBIDDEN",
      "You do not have access to this workspace.",
    );
  }

  return context;
}
