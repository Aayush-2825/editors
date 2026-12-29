/**
 * Billing console actions for one workspace (F11, D17): platform admins only.
 * Responses carry billing metadata and storage totals, never content rows.
 */
import type { PaymentProviders } from "@repo/billing";
import { requirePlatformAdmin, type AppAuth, type SendAuthEmailFn } from "@repo/auth";
import { createRepository, desc, eq, workspaceInvoices, workspaces, type Database } from "@repo/db";
import {
  computeStorageQuotaState,
  createInvoiceSchema,
  extendGraceSchema,
  recordPaymentSchema,
  recordSetupFeeSchema,
  voidInvoiceSchema,
} from "@repo/shared";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { createInvoice, runGraceCheck } from "../commands/billing.js";
import { resendOwnerInvitation } from "../commands/invitations.js";
import { extendGrace, recordPayment, recordSetupFee, voidInvoice } from "../commands/invoices.js";
import { CONSOLE_ACTOR } from "../lib/audit-view.js";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import { idempotently } from "../lib/idempotency.js";
import { getClientIp, getUserAgent, requireAuthenticatedActor } from "../middleware/auth-tenant.js";

export interface PlatformBillingRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  sendEmail: SendAuthEmailFn;
  providers: PaymentProviders;
}

const params = z.object({ workspaceId: z.string().min(1) });
const invoiceParams = params.extend({ invoiceId: z.string().min(1) });

/** What the console mails the owner of a workspace it made, the first time and again. */
export function ownerInvitationMail(
  domainConfig: Pick<DomainConfig, "appUrl">,
  workspace: { id: string; name: string; slug: string },
  invitation: { id: string; email: string },
  inviterName: string,
) {
  return {
    type: "workspace_invitation" as const,
    to: invitation.email,
    subject: `You are invited to launch ${workspace.name}`,
    url: `${domainConfig.appUrl.replace(/\/+$/, "")}/accept-invite?id=${encodeURIComponent(invitation.id)}`,
    invitationId: invitation.id,
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    workspaceSlug: workspace.slug,
    inviterName,
    role: "agency_owner" as const,
  };
}

export function createPlatformBillingRoutes(deps: PlatformBillingRoutesDeps): FastifyPluginAsyncZod {
  const repository = createRepository(deps.db);
  const workspaceBase = "/api/v1/platform/workspaces/:workspaceId";
  const base = `${workspaceBase}/billing`;
  const invoiceBase = `${base}/invoices/:invoiceId`;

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
    return { repo, workspace, audit, admin: actor };
  }

  return async (app) => {
    app.get(base, { schema: { params } }, async (request) => {
      const { repo, workspace } = await open(request, request.params.workspaceId);
      const [usage, invoices] = await Promise.all([
        repo.storageUsage(),
        repo.select().from(workspaceInvoices).orderBy(desc(workspaceInvoices.createdAt)).limit(20),
      ]);
      return {
        workspace,
        ...usage,
        quotaState: computeStorageQuotaState({ ...workspace.planConfig, billedBytes: usage.billedBytes }),
        invoices,
      };
    });

    app.post(`${base}/invoices`, { schema: { params, body: createInvoiceSchema } }, async (request, reply) => {
      const { repo, audit } = await open(request, request.params.workspaceId);
      return idempotently(repo, request, reply, audit.actorUserId, (complete) =>
        createInvoice(repo, { ...request.body, domainConfig: deps.domainConfig, audit, metadata: { actor: CONSOLE_ACTOR } }, complete),
      );
    });

    app.post(`${base}/run-grace-check`, { schema: { params } }, async (request) => {
      const { repo, audit } = await open(request, request.params.workspaceId);
      return runGraceCheck(repo, audit);
    });

    app.post(`${invoiceBase}/record-payment`, { schema: { params: invoiceParams, body: recordPaymentSchema } }, async (request, reply) => {
      const { repo, audit } = await open(request, request.params.workspaceId);
      return idempotently(repo, request, reply, audit.actorUserId, (complete) =>
        recordPayment(repo, deps.providers, request.params.invoiceId, request.body, audit, complete), 200);
    });

    app.post(`${invoiceBase}/void`, { schema: { params: invoiceParams, body: voidInvoiceSchema } }, async (request, reply) => {
      const { repo, audit } = await open(request, request.params.workspaceId);
      return idempotently(repo, request, reply, audit.actorUserId, (complete) =>
        voidInvoice(repo, deps.providers, request.params.invoiceId, request.body, audit, complete), 200);
    });

    app.post(`${invoiceBase}/extend-grace`, { schema: { params: invoiceParams, body: extendGraceSchema } }, async (request, reply) => {
      const { repo, audit } = await open(request, request.params.workspaceId);
      return idempotently(repo, request, reply, audit.actorUserId, (complete) =>
        extendGrace(repo, request.params.invoiceId, request.body, audit, complete), 200);
    });

    app.post(`${workspaceBase}/setup-fee`, { schema: { params, body: recordSetupFeeSchema } }, async (request, reply) => {
      const { repo, audit } = await open(request, request.params.workspaceId);
      return idempotently(repo, request, reply, audit.actorUserId, (complete) =>
        recordSetupFee(repo, request.body, audit, complete), 200);
    });

    app.post(`${workspaceBase}/owner-invitation/resend`, { schema: { params } }, async (request, reply) => {
      const { repo, workspace, audit, admin } = await open(request, request.params.workspaceId);
      const mail = ({ id, email }: { id: string; email: string }) =>
        deps.sendEmail(ownerInvitationMail(deps.domainConfig, workspace, { id, email }, admin.name));
      return idempotently(repo, request, reply, audit.actorUserId, (complete) => resendOwnerInvitation(repo, audit, mail, complete), 200);
    });
  };
}
