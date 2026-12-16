import type { AppAuth } from "@repo/auth";
import { actorUserId } from "@repo/authz";
import type { Database } from "@repo/db";
import {
  completeUploadSchema,
  createUploadSchema,
  signUploadRequestSchema,
  startedUploadSchema,
  UPLOAD_SIGNED_URL_TTL_SECONDS,
} from "@repo/shared";
import type { StorageClient } from "@repo/storage";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { abortUpload, completeUpload, getUpload, markUploadStarted, prepareUpload, reserveUpload, signUpload } from "../commands/uploads.js";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import { idempotently } from "../lib/idempotency.js";
import { getClientIp, getUserAgent } from "../middleware/auth-tenant.js";
import { requireRequestAuthz, type RequestAuthz } from "../middleware/authz.js";

export interface UploadRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  storage?: StorageClient;
}

const params = z.object({ id: z.string().min(1) });
const BASE = "/api/v1/workspace/uploads";

export function createUploadRoutes(deps: UploadRoutesDeps): FastifyPluginAsyncZod {
  const storage = (): StorageClient => {
    if (!deps.storage) throw new ApiHttpError(503, "STORAGE_UNAVAILABLE", "Object storage client is not configured.");
    return deps.storage;
  };
  const audit = (request: FastifyRequest, authz: RequestAuthz) => ({
    actorUserId: actorUserId(authz.actor),
    ipAddress: getClientIp(request),
    userAgent: getUserAgent(request),
  });

  return async (app) => {
    app.post(BASE, { schema: { body: createUploadSchema } }, async (request, reply) => {
      const authz = await requireRequestAuthz(deps, request);
      if (authz.actor.kind !== "member") throw new ApiHttpError(403, "FORBIDDEN", "Only staff can upload.");
      const userId = actorUserId(authz.actor)!;
      const plan = await prepareUpload({ authz, userId, body: request.body, audit: audit(request, authz) });
      return idempotently(authz.repo, request, reply, userId, (complete) => reserveUpload(plan, complete));
    });

    app.post(`${BASE}/:id/sign`, { schema: { params, body: signUploadRequestSchema } }, async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      return signUpload(authz, storage(), request.params.id, request.body, UPLOAD_SIGNED_URL_TTL_SECONDS);
    });

    app.post(`${BASE}/:id/started`, { schema: { params, body: startedUploadSchema } }, async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      return markUploadStarted(authz, storage(), request.params.id, request.body.uploadId);
    });

    app.get(`${BASE}/:id`, { schema: { params } }, async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      return getUpload(authz, deps.storage, request.params.id);
    });

    app.post(`${BASE}/:id/complete`, { schema: { params, body: completeUploadSchema } }, async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      return completeUpload(authz, storage(), request.params.id, audit(request, authz));
    });

    app.post(`${BASE}/:id/abort`, { schema: { params } }, async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      return abortUpload(authz, deps.storage, request.params.id, audit(request, authz));
    });
  };
}
