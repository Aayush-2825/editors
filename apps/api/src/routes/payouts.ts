import {
  requireActiveWritableWorkspace,
  requireWorkspaceMember,
  type AppAuth,
} from "@repo/auth";
import {
  and,
  asc,
  auditLogs,
  desc,
  editorCompensationProfiles,
  editorLedgerEntries,
  eq,
  generateId,
  inArray,
  payoutRequests,
  sql,
  users,
  workspaceMembers,
  workspaces,
  type Database,
  createRepository,
} from "@repo/db";
import {
  canManagePayouts,
  canRequestPayout,
  canSendEditorTip,
  canViewPayouts,
  createLedgerAdjustmentSchema,
  createPayoutRequestSchema,
  reviewPayoutRequestSchema,
  upsertCompensationProfileSchema,
  type WorkspaceRole,
} from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { assertInWorkspace } from "../lib/assert-in-workspace.js";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import {
  getClientIp,
  getUserAgent,
  requireAuthenticatedActor,
  resolveVerifiedTenantContext,
} from "../middleware/auth-tenant.js";

export interface PayoutRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

const PAYOUT_VIEW_ROLES: readonly WorkspaceRole[] = [
  "agency_owner",
  "project_manager",
  "editor",
];

export function createPayoutRoutes(
  deps: PayoutRoutesDeps,
): FastifyPluginAsyncZod {
  async function computeEditorBalance(
    txOrDb: Pick<Database, "select">,
    workspaceId: string,
    editorUserId: string,
  ) {
    const [earnedRow] = await txOrDb
      .select({
        total: sql<number>`coalesce(sum(${editorLedgerEntries.amountCents}), 0)::int`,
      })
      .from(editorLedgerEntries)
      .where(
        and(
          eq(editorLedgerEntries.workspaceId, workspaceId),
          eq(editorLedgerEntries.editorUserId, editorUserId),
        ),
      );

    const [tipsRow] = await txOrDb
      .select({
        total: sql<number>`coalesce(sum(${editorLedgerEntries.amountCents}), 0)::int`,
      })
      .from(editorLedgerEntries)
      .where(
        and(
          eq(editorLedgerEntries.workspaceId, workspaceId),
          eq(editorLedgerEntries.editorUserId, editorUserId),
          eq(editorLedgerEntries.entryType, "tip"),
        ),
      );

    const [claimedRow] = await txOrDb
      .select({
        total: sql<number>`coalesce(sum(${payoutRequests.amountCents}), 0)::int`,
      })
      .from(payoutRequests)
      .where(
        and(
          eq(payoutRequests.workspaceId, workspaceId),
          eq(payoutRequests.editorUserId, editorUserId),
          inArray(payoutRequests.status, ["pending", "approved", "paid"]),
        ),
      );

    const monthStart = new Date();
    monthStart.setUTCDate(1);
    monthStart.setUTCHours(0, 0, 0, 0);

    const [monthRow] = await txOrDb
      .select({
        total: sql<number>`coalesce(sum(${editorLedgerEntries.amountCents}), 0)::int`,
      })
      .from(editorLedgerEntries)
      .where(
        and(
          eq(editorLedgerEntries.workspaceId, workspaceId),
          eq(editorLedgerEntries.editorUserId, editorUserId),
          sql`${editorLedgerEntries.createdAt} >= ${monthStart}`,
        ),
      );

    const totalEarnedCents = Number(earnedRow?.total ?? 0);
    const totalTipsCents = Number(tipsRow?.total ?? 0);
    const totalClaimedCents = Number(claimedRow?.total ?? 0);
    const approvedThisMonthCents = Number(monthRow?.total ?? 0);
    const owedNowCents = Math.max(0, totalEarnedCents - totalClaimedCents);

    return {
      totalEarnedCents,
      totalTipsCents,
      totalClaimedCents,
      approvedThisMonthCents,
      owedNowCents,
    };
  }

  const repository = createRepository(deps.db);

  return async (app) => {
    app.get(
      "/api/v1/workspace/payouts/summary",
      {
        schema: {
          querystring: z.object({
            editorUserId: z.string().trim().min(1).optional(),
          }),
        },
      },
      async (request) => {
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireWorkspaceMember(ctx, PAYOUT_VIEW_ROLES);

        if (!canViewPayouts(ctx.role) || ctx.isPlatformAdmin) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "Payouts are not available for your role.",
          );
        }

        const [ws] = await repo
          .select({ payoutsEnabled: workspaces.payoutsEnabled })
          .from(workspaces)
          .where(eq(workspaces.id, ctx.workspaceId))
          .limit(1);

        const isManager =
          ctx.role === "agency_owner" || ctx.role === "project_manager";

        const targetEditorId = isManager
          ? request.query.editorUserId
          : actor.userId;

        const editorMembers = await repo
          .select({
            userId: workspaceMembers.userId,
            name: users.name,
            email: users.email,
            role: workspaceMembers.role,
          })
          .from(workspaceMembers)
          .innerJoin(users, eq(workspaceMembers.userId, users.id))
          .where(
            and(
              eq(workspaceMembers.workspaceId, ctx.workspaceId),
              inArray(workspaceMembers.role, ["editor", "project_manager", "agency_owner"]),
              ...(!isManager ? [eq(workspaceMembers.userId, actor.userId)] : []),
            ),
          )
          .orderBy(asc(users.name));

        const profiles = await repo
          .select()
          .from(editorCompensationProfiles)
          .where(eq(editorCompensationProfiles.workspaceId, ctx.workspaceId));

        const profileByUser = new Map(profiles.map((p) => [p.userId, p]));

        const editors = await Promise.all(
          editorMembers.map(async (m) => {
            const balance = await computeEditorBalance(
              repo,
              ctx.workspaceId,
              m.userId,
            );
            const prof = profileByUser.get(m.userId);
            return {
              userId: m.userId,
              name: m.name,
              email: m.email,
              role: m.role,
              rateMode: prof?.rateMode ?? "per_approved_task",
              rateCents: prof?.rateCents ?? 0,
              currency: prof?.currency ?? "USD",
              ...balance,
            };
          }),
        );

        const ledgerConditions = [
          eq(editorLedgerEntries.workspaceId, ctx.workspaceId),
        ];
        if (targetEditorId) {
          ledgerConditions.push(
            eq(editorLedgerEntries.editorUserId, targetEditorId),
          );
        }

        const ledgerEntries = await repo
          .select({
            id: editorLedgerEntries.id,
            editorUserId: editorLedgerEntries.editorUserId,
            editorName: users.name,
            projectId: editorLedgerEntries.projectId,
            taskId: editorLedgerEntries.taskId,
            entryType: editorLedgerEntries.entryType,
            amountCents: editorLedgerEntries.amountCents,
            currency: editorLedgerEntries.currency,
            note: editorLedgerEntries.note,
            createdAt: editorLedgerEntries.createdAt,
          })
          .from(editorLedgerEntries)
          .innerJoin(users, eq(editorLedgerEntries.editorUserId, users.id))
          .where(and(...ledgerConditions))
          .orderBy(desc(editorLedgerEntries.createdAt))
          .limit(50);

        const requestConditions = [
          eq(payoutRequests.workspaceId, ctx.workspaceId),
        ];
        if (targetEditorId) {
          requestConditions.push(
            eq(payoutRequests.editorUserId, targetEditorId),
          );
        }

        const requests = await repo
          .select({
            id: payoutRequests.id,
            editorUserId: payoutRequests.editorUserId,
            editorName: users.name,
            amountCents: payoutRequests.amountCents,
            currency: payoutRequests.currency,
            payoutMethod: payoutRequests.payoutMethod,
            payoutDetails: payoutRequests.payoutDetails,
            status: payoutRequests.status,
            externalReference: payoutRequests.externalReference,
            note: payoutRequests.note,
            reviewedAt: payoutRequests.reviewedAt,
            createdAt: payoutRequests.createdAt,
          })
          .from(payoutRequests)
          .innerJoin(users, eq(payoutRequests.editorUserId, users.id))
          .where(and(...requestConditions))
          .orderBy(desc(payoutRequests.createdAt))
          .limit(50);

        return {
          payoutsEnabled: ws?.payoutsEnabled ?? false,
          editors,
          ledgerEntries,
          requests,
        };
      },
    );

    app.patch(
      "/api/v1/workspace/payouts/settings",
      {
        schema: {
          body: z.object({ payoutsEnabled: z.boolean() }),
        },
      },
      async (request) => {
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx);

        if (!canManagePayouts(ctx.role) || ctx.isPlatformAdmin) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "Only agency owners can change workspace payout settings.",
          );
        }

        await repo
          .update(workspaces)
          .set({
            payoutsEnabled: request.body.payoutsEnabled,
            updatedAt: new Date(),
          })
          .where(eq(workspaces.id, ctx.workspaceId));

        return { payoutsEnabled: request.body.payoutsEnabled };
      },
    );

    app.put(
      "/api/v1/workspace/payouts/profiles/:userId",
      {
        schema: {
          params: z.object({ userId: z.string().min(1) }),
          body: upsertCompensationProfileSchema,
        },
      },
      async (request) => {
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx);

        if (!canManagePayouts(ctx.role) || ctx.isPlatformAdmin) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "Only agency owners can configure editor compensation rates.",
          );
        }

        const [member] = await repo
          .select({ id: workspaceMembers.id })
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.workspaceId, ctx.workspaceId),
              eq(workspaceMembers.userId, request.params.userId),
            ),
          )
          .limit(1);

        if (!member) {
          throw new ApiHttpError(
            404,
            "MEMBER_NOT_FOUND",
            "Target workspace member not found.",
          );
        }

        const [existing] = await repo
          .select({ id: editorCompensationProfiles.id })
          .from(editorCompensationProfiles)
          .where(
            and(
              eq(editorCompensationProfiles.workspaceId, ctx.workspaceId),
              eq(editorCompensationProfiles.userId, request.params.userId),
            ),
          )
          .limit(1);

        const now = new Date();
        let profile;
        if (existing) {
          const [updated] = await repo
            .update(editorCompensationProfiles)
            .set({
              rateMode: request.body.rateMode,
              rateCents: request.body.rateCents,
              currency: request.body.currency,
              updatedAt: now,
            })
            .where(eq(editorCompensationProfiles.id, existing.id))
            .returning();
          profile = updated!;
        } else {
          const [created] = await repo
            .insert(editorCompensationProfiles)
            .values({
              id: generateId(),
              workspaceId: ctx.workspaceId,
              userId: request.params.userId,
              rateMode: request.body.rateMode,
              rateCents: request.body.rateCents,
              currency: request.body.currency,
              createdAt: now,
              updatedAt: now,
            })
            .returning();
          profile = created!;
        }

        await repo.insert(auditLogs).values({
          id: generateId(),
          workspaceId: ctx.workspaceId,
          actorUserId: actor.userId,
          action: "payout.profile_updated",
          targetType: "editor_compensation_profile",
          targetId: profile.id,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: {
            editorUserId: request.params.userId,
            rateMode: request.body.rateMode,
            rateCents: request.body.rateCents,
            currency: request.body.currency,
          },
        });

        return { profile };
      },
    );

    app.post(
      "/api/v1/workspace/payouts/ledger",
      {
        schema: {
          body: createLedgerAdjustmentSchema,
        },
      },
      async (request, reply) => {
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx);

        if (!canSendEditorTip(ctx.role) || ctx.isPlatformAdmin) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "Only agency owners can send editor tips or adjustments.",
          );
        }

        if (
          request.body.entryType === "tip" &&
          request.body.amountCents <= 0
        ) {
          throw new ApiHttpError(
            400,
            "INVALID_AMOUNT",
            "Tips must be a positive amount.",
          );
        }

        const [member] = await repo
          .select({ id: workspaceMembers.id })
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.workspaceId, ctx.workspaceId),
              eq(workspaceMembers.userId, request.body.editorUserId),
            ),
          )
          .limit(1);

        if (!member) {
          throw new ApiHttpError(
            404,
            "MEMBER_NOT_FOUND",
            "Target editor not found in workspace.",
          );
        }

        await assertInWorkspace(repo, "project", request.body.projectId);
        await assertInWorkspace(repo, "task", request.body.taskId);

        const [entry] = await repo
          .insert(editorLedgerEntries)
          .values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            editorUserId: request.body.editorUserId,
            projectId: request.body.projectId ?? null,
            taskId: request.body.taskId ?? null,
            entryType: request.body.entryType,
            amountCents: request.body.amountCents,
            currency: request.body.currency,
            note: request.body.note,
            createdById: actor.userId,
          })
          .returning();

        await repo.insert(auditLogs).values({
          id: generateId(),
          workspaceId: ctx.workspaceId,
          actorUserId: actor.userId,
          action:
            request.body.entryType === "tip"
              ? "payout.tip_sent"
              : "payout.ledger_adjusted",
          targetType: "editor_ledger_entry",
          targetId: entry!.id,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: {
            editorUserId: request.body.editorUserId,
            amountCents: request.body.amountCents,
            currency: request.body.currency,
          },
        });

        return reply.status(201).send({ entry });
      },
    );

    app.post(
      "/api/v1/workspace/payouts/requests",
      {
        schema: {
          body: createPayoutRequestSchema,
        },
      },
      async (request, reply) => {
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx);

        if (!canRequestPayout(ctx.role) || ctx.isPlatformAdmin) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "Only editors can submit payout requests.",
          );
        }

        const created = await repo.transaction(async (tx) => {
          // Transactional row lock on workspace_members prevents concurrent requests
          // from reading the same owed balance and overdrawing.
          const locked = await tx
            .select({ id: workspaceMembers.id })
            .from(workspaceMembers)
            .where(
              and(
                eq(workspaceMembers.workspaceId, ctx.workspaceId),
                eq(workspaceMembers.userId, actor.userId),
              ),
            )
            .for("update");
          if (locked.length === 0) {
            throw new ApiHttpError(
              403,
              "FORBIDDEN",
              "Workspace membership required.",
            );
          }

          const balance = await computeEditorBalance(
            tx,
            ctx.workspaceId,
            actor.userId,
          );

          if (request.body.amountCents > balance.owedNowCents) {
            throw new ApiHttpError(
              409,
              "INSUFFICIENT_BALANCE",
              `Requested amount exceeds available owed balance (${balance.owedNowCents} cents).`,
            );
          }

          const [prof] = await tx
            .select({ currency: editorCompensationProfiles.currency })
            .from(editorCompensationProfiles)
            .where(
              and(
                eq(editorCompensationProfiles.workspaceId, ctx.workspaceId),
                eq(editorCompensationProfiles.userId, actor.userId),
              ),
            )
            .limit(1);

          const [reqRow] = await tx
            .insert(payoutRequests)
            .values({
              id: generateId(),
              workspaceId: ctx.workspaceId,
              editorUserId: actor.userId,
              amountCents: request.body.amountCents,
              currency: prof?.currency ?? "USD",
              payoutMethod: request.body.payoutMethod,
              payoutDetails: request.body.payoutDetails,
              note: request.body.note ?? null,
              status: "pending",
            })
            .returning();

          return reqRow!;
        });

        await repo.insert(auditLogs).values({
          id: generateId(),
          workspaceId: ctx.workspaceId,
          actorUserId: actor.userId,
          action: "payout.request_submitted",
          targetType: "payout_request",
          targetId: created.id,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: {
            amountCents: created.amountCents,
            payoutMethod: created.payoutMethod,
          },
        });

        return reply.status(201).send({ request: created });
      },
    );

    app.patch(
      "/api/v1/workspace/payouts/requests/:requestId",
      {
        schema: {
          params: z.object({ requestId: z.string().min(1) }),
          body: reviewPayoutRequestSchema,
        },
      },
      async (request) => {
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx);

        if (!canManagePayouts(ctx.role) || ctx.isPlatformAdmin) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "Only agency owners can review or settle payout requests.",
          );
        }

        const [existing] = await repo
          .select()
          .from(payoutRequests)
          .where(
            and(
              eq(payoutRequests.id, request.params.requestId),
              eq(payoutRequests.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!existing) {
          throw new ApiHttpError(
            404,
            "PAYOUT_REQUEST_NOT_FOUND",
            "Payout request not found.",
          );
        }

        const now = new Date();
        const [updated] = await repo
          .update(payoutRequests)
          .set({
            status: request.body.status,
            externalReference:
              request.body.externalReference ?? existing.externalReference,
            note: request.body.note ?? existing.note,
            reviewedById: actor.userId,
            reviewedAt: now,
            updatedAt: now,
          })
          .where(eq(payoutRequests.id, existing.id))
          .returning();

        await repo.insert(auditLogs).values({
          id: generateId(),
          workspaceId: ctx.workspaceId,
          actorUserId: actor.userId,
          action: `payout.request_${request.body.status}`,
          targetType: "payout_request",
          targetId: existing.id,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: {
            editorUserId: existing.editorUserId,
            amountCents: existing.amountCents,
            externalReference: request.body.externalReference ?? null,
          },
        });

        return { request: updated };
      },
    );
  };
}
