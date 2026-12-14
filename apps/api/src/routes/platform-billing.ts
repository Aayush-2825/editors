/**
 * Billing console actions for one workspace (F11, D17): platform admins only.
 * Responses carry billing metadata and storage totals, never content rows.
 */
import { requirePlatformAdmin, type AppAuth } from "@repo/auth";
import { createRepository, desc, eq, workspaceInvoices, workspaces, type Database } from "@repo/db";
import { sumBilledStorageByWorkspace } from "@repo/db/lookups";
import { computeStorageQuotaState, createInvoiceSchema } from "@repo/shared";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { createInvoice, ownerNotifier, runGraceCheck } from "../commands/billing.js";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import { idempotently } from "../lib/idempotency.js";
import { getClientIp, getUserAgent, requireAuthenticatedActor } from "../middleware/auth-tenant.js";
import type { NotificationService } from "../services/notifications.js";

export interface PlatformBillingRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  notificationService?: NotificationService;
}

const params = z.object({ workspaceId: z.string().min(1) });

export function createPlatformBillingRoutes(deps: PlatformBillingRoutesDeps): FastifyPluginAsyncZod {
  const repository = createRepository(deps.db);
  const notify = ownerNotifier(repository, deps.notificationService);
  const base = "/api/v1/platform/workspaces/:workspaceId/billing";

  /** The platform admin's scope on one existing workspace. */
  async function open(request: FastifyRequest, workspaceId: string) {
    const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
    requirePlatformAdmin(actor);
    const repo = repository.systemScope(workspaceId, "platform billing console");
    const [workspace] = await repo
      .select({
        id: workspaces.id,
        name: workspaces.name,
        slug: workspaces.slug,
        status: workspaces.status,
        rowVersion: workspaces.rowVersion,
        setupFeeStatus: workspaces.setupFeeStatus,
        planConfig: workspaces.planConfig,
      })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .limit(1);
    if (!workspace) throw new ApiHttpError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
    const audit = {
      actorUserId: actor.userId,
      ipAddress: getClientIp(request),
      userAgent: getUserAgent(request),
    };
    return { repo, workspace, audit };
  }

  return async (app) => {
    app.get(base, { schema: { params } }, async (request) => {
      const { repo, workspace } = await open(request, request.params.workspaceId);
      const [[usage], invoices] = await Promise.all([
        sumBilledStorageByWorkspace(deps.db, workspace.id),
        repo.select().from(workspaceInvoices).orderBy(desc(workspaceInvoices.createdAt)).limit(20),
      ]);
      const billedBytes = usage?.billedBytes ?? 0;
      return {
        workspace,
        billedBytes,
        previewBytes: usage?.previewBytes ?? 0,
        quotaState: computeStorageQuotaState({
          billedBytes,
          quotaBytes: workspace.planConfig.storageQuotaBytes,
          overageEnabled: workspace.planConfig.overageEnabled,
        }),
        invoices,
      };
    });

    app.post(`${base}/invoices`, { schema: { params, body: createInvoiceSchema } }, async (request, reply) => {
      const { repo, audit } = await open(request, request.params.workspaceId);
      return idempotently(repo, request, reply, audit.actorUserId, (complete) =>
        createInvoice(repo, { ...request.body, appUrl: deps.domainConfig.appUrl, audit }, complete),
      );
    });

    app.post(`${base}/run-grace-check`, { schema: { params } }, async (request) => {
      const { repo, audit } = await open(request, request.params.workspaceId);
      return runGraceCheck(repo, notify, audit);
    });
  };
}
