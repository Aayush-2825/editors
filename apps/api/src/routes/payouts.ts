import type { AppAuth } from "@repo/auth";
import { actorUserId, authorize, domainActorFor, toPerm } from "@repo/authz";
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
  keyset,
  users,
  workspaceMembers,
  workspaces,
  type Database,
  type ScopedRepository,
  sumOrZero,
  gte,
} from "@repo/db";
import {
  createLedgerAdjustmentSchema,
  createPayoutRequestSchema,
  reviewPayoutRequestSchema,
  upsertCompensationProfileSchema,
  payoutSummaryQuerySchema,
} from "@repo/shared";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { payouts as payoutCommands } from "../commands/index.js";
import { assertInWorkspace } from "../lib/assert-in-workspace.js";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import { getClientIp, getUserAgent } from "../middleware/auth-tenant.js";
import { assertAllowed, requireRequestAuthz } from "../middleware/authz.js";

export interface PayoutRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

/** Balances for a set of editors in a fixed number of queries. */
async function editorBalances(
  repo: Pick<ScopedRepository, "select">,
  editorUserIds: readonly string[],
) {
  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);

  const ofLedger = inArray(editorLedgerEntries.editorUserId, [...editorUserIds]);
  const earned = await repo
    .select({
      userId: editorLedgerEntries.editorUserId,
      entryType: editorLedgerEntries.entryType,
      total: sumOrZero(editorLedgerEntries.amountCents),
    })
    .from(editorLedgerEntries)
    .where(ofLedger)
    .groupBy(editorLedgerEntries.editorUserId, editorLedgerEntries.entryType);
  const thisMonth = await repo
    .select({
      userId: editorLedgerEntries.editorUserId,
      total: sumOrZero(editorLedgerEntries.amountCents),
    })
    .from(editorLedgerEntries)
    .where(and(ofLedger, gte(editorLedgerEntries.createdAt, monthStart)))
    .groupBy(editorLedgerEntries.editorUserId);
  const claimed = await repo
    .select({
      userId: payoutRequests.editorUserId,
      total: sumOrZero(payoutRequests.amountCents),
    })
    .from(payoutRequests)
    .where(
      and(
        inArray(payoutRequests.editorUserId, [...editorUserIds]),
        inArray(payoutRequests.status, ["pending", "approved", "paid"]),
      ),
    )
    .groupBy(payoutRequests.editorUserId);

  return (userId: string) => {
    const mine = earned.filter((row) => row.userId === userId);
    const totalEarnedCents = mine.reduce((sum, row) => sum + Number(row.total), 0);
    const totalTipsCents = Number(mine.find((row) => row.entryType === "tip")?.total ?? 0);
    const totalClaimedCents = Number(claimed.find((row) => row.userId === userId)?.total ?? 0);
    return {
      totalEarnedCents,
      totalTipsCents,
      totalClaimedCents,
      approvedThisMonthCents: Number(thisMonth.find((row) => row.userId === userId)?.total ?? 0),
      owedNowCents: Math.max(0, totalEarnedCents - totalClaimedCents),
    };
  };
}

export function createPayoutRoutes(
  deps: PayoutRoutesDeps,
): FastifyPluginAsyncZod {
  /** The caller, once `action` on the workspace is allowed. */
  const allowed = async (
    request: FastifyRequest,
    action: "view_payouts" | "manage_payouts" | "request_payout",
  ) => {
    const authz = await requireRequestAuthz(deps, request);
    const { repo } = authz;
    const ref = { kind: "workspace", id: repo.workspaceId } as const;
    const policy = await authz.authorize(ref, action);
    return {
      authz,
      repo,
      userId: actorUserId(authz.actor)!,
      workspaceId: repo.workspaceId,
      permitted: authz.allowedActions(policy, ref),
      audit: {
        ipAddress: getClientIp(request),
        userAgent: getUserAgent(request),
      },
    };
  };

  return async (app) => {
    app.get(
      "/api/v1/workspace/payouts/summary",
      {
        schema: {
          querystring: payoutSummaryQuerySchema,
        },
      },
      async (request) => {
        const { authz, repo, userId, workspaceId, permitted } = await allowed(request, "view_payouts");

        const [ws] = await repo
          .select({ payoutsEnabled: workspaces.payoutsEnabled })
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .limit(1);

        const seesAll = permitted.actions.includes("view_all_payouts");

        const targetEditorId = seesAll ? request.query.editorUserId : userId;
        // Both lists are newest first; each has its own cursor.
        const listKeys = <T extends typeof editorLedgerEntries | typeof payoutRequests>(
          list: string,
          table: T,
          cursor: string | undefined,
        ) =>
          keyset({
            list,
            filters: { editorUserId: targetEditorId },
            sortBy: table.createdAt,
            id: table.id,
            direction: "desc",
            limit: request.query.limit,
            cursor,
          });
        const ledgerKeys = listKeys("payout-ledger", editorLedgerEntries, request.query.ledgerCursor);
        const requestKeys = listKeys("payout-requests", payoutRequests, request.query.requestsCursor);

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
              eq(workspaceMembers.workspaceId, workspaceId),
              inArray(workspaceMembers.role, ["editor", "project_manager", "agency_owner"]),
              ...(!seesAll ? [eq(workspaceMembers.userId, userId)] : []),
            ),
          )
          .orderBy(asc(users.name));

        const profiles = await repo
          .select()
          .from(editorCompensationProfiles)
          .where(eq(editorCompensationProfiles.workspaceId, workspaceId));

        const profileByUser = new Map(profiles.map((p) => [p.userId, p]));

        const balanceOf = await editorBalances(
          repo,
          editorMembers.map((m) => m.userId),
        );
        const editors = editorMembers.map((m) => {
          const prof = profileByUser.get(m.userId);
          return {
            userId: m.userId,
            name: m.name,
            email: m.email,
            role: m.role,
            rateMode: prof?.rateMode ?? "per_deliverable",
            rateCents: prof?.rateCents ?? 0,
            currency: prof?.currency ?? "USD",
            ...balanceOf(m.userId),
          };
        });

        const ledgerConditions = [
          eq(editorLedgerEntries.workspaceId, workspaceId),
        ];
        if (targetEditorId) {
          ledgerConditions.push(
            eq(editorLedgerEntries.editorUserId, targetEditorId),
          );
        }

        const ledgerRows = await repo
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
            cursorKey: ledgerKeys.key,
          })
          .from(editorLedgerEntries)
          .innerJoin(users, eq(editorLedgerEntries.editorUserId, users.id))
          .where(and(...ledgerConditions, ledgerKeys.after))
          .orderBy(...ledgerKeys.orderBy)
          .limit(ledgerKeys.fetch);
        const ledger = ledgerKeys.page(ledgerRows, (row) => row.id);

        const requestConditions = [
          eq(payoutRequests.workspaceId, workspaceId),
        ];
        if (targetEditorId) {
          requestConditions.push(
            eq(payoutRequests.editorUserId, targetEditorId),
          );
        }

        const requestRows = await repo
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
            selfSettled: payoutRequests.selfSettled,
            rowVersion: payoutRequests.rowVersion,
            createdAt: payoutRequests.createdAt,
            cursorKey: requestKeys.key,
          })
          .from(payoutRequests)
          .innerJoin(users, eq(payoutRequests.editorUserId, users.id))
          .where(and(...requestConditions, requestKeys.after))
          .orderBy(...requestKeys.orderBy)
          .limit(requestKeys.fetch);
        const { items: requests, nextCursor: requestsNextCursor } = requestKeys.page(requestRows, (row) => row.id);

        // One load for the page: each row says who may settle or reject it.
        const rowPolicy = await authz.load({ payoutRequestIds: requests.map((r) => r.id) });

        return {
          payoutsEnabled: ws?.payoutsEnabled ?? false,
          editors,
          ledgerEntries: ledger.items,
          ledgerNextCursor: ledger.nextCursor,
          requestsNextCursor,
          requests: requests.map((row) => ({
            ...row,
            _perm: toPerm(
              authz.allowedActions(rowPolicy, { kind: "payout_request", id: row.id }),
              row.rowVersion,
            ),
          })),
          _perm: toPerm(permitted),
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
        const { repo, userId, workspaceId, audit } = await allowed(request, "manage_payouts");
        const { payoutsEnabled } = request.body;

        await repo.transaction(async (tx) => {
          await tx
            .update(workspaces)
            .set({ payoutsEnabled, updatedAt: new Date() })
            .where(eq(workspaces.id, workspaceId));
          await tx.insert(auditLogs).values({
            id: generateId(),
            workspaceId,
            actorUserId: userId,
            action: "payout.settings_updated",
            targetType: "workspace",
            targetId: workspaceId,
            ...audit,
            metadata: { payoutsEnabled },
          });
        });

        return { payoutsEnabled };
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
        const { repo, userId, workspaceId, audit } = await allowed(request, "manage_payouts");

        const [member] = await repo
          .select({ id: workspaceMembers.id })
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.workspaceId, workspaceId),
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

        const profile = await repo.transaction(async (tx) => {
          const [existing] = await tx
            .select({ id: editorCompensationProfiles.id })
            .from(editorCompensationProfiles)
            .where(eq(editorCompensationProfiles.userId, request.params.userId))
            .limit(1);

          const now = new Date();
          const rate = {
            rateMode: request.body.rateMode,
            rateCents: request.body.rateCents,
            currency: request.body.currency,
            updatedAt: now,
          };
          const [saved] = existing
            ? await tx
                .update(editorCompensationProfiles)
                .set(rate)
                .where(eq(editorCompensationProfiles.id, existing.id))
                .returning()
            : await tx
                .insert(editorCompensationProfiles)
                .values({
                  id: generateId(),
                  workspaceId,
                  userId: request.params.userId,
                  ...rate,
                  createdAt: now,
                })
                .returning();

          await tx.insert(auditLogs).values({
            id: generateId(),
            workspaceId,
            actorUserId: userId,
            action: "payout.profile_updated",
            targetType: "editor_compensation_profile",
            targetId: saved!.id,
            ...audit,
            metadata: {
              editorUserId: request.params.userId,
              rateMode: request.body.rateMode,
              rateCents: request.body.rateCents,
              currency: request.body.currency,
            },
          });
          return saved!;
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
        const { repo, userId, workspaceId, audit } = await allowed(request, "manage_payouts");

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
              eq(workspaceMembers.workspaceId, workspaceId),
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

        const entry = await repo.transaction(async (tx) => {
          const [created] = await tx
            .insert(editorLedgerEntries)
            .values({
              id: generateId(),
              workspaceId,
              editorUserId: request.body.editorUserId,
              projectId: request.body.projectId ?? null,
              taskId: request.body.taskId ?? null,
              entryType: request.body.entryType,
              amountCents: request.body.amountCents,
              currency: request.body.currency,
              note: request.body.note,
              createdById: userId,
            })
            .returning();
          await tx.insert(auditLogs).values({
            id: generateId(),
            workspaceId,
            actorUserId: userId,
            action: request.body.entryType === "tip" ? "payout.tip_sent" : "payout.ledger_adjusted",
            targetType: "editor_ledger_entry",
            targetId: created!.id,
            ...audit,
            metadata: {
              editorUserId: request.body.editorUserId,
              amountCents: request.body.amountCents,
              currency: request.body.currency,
            },
          });
          return created!;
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
        const { repo, userId, workspaceId, audit } = await allowed(request, "request_payout");

        const created = await repo.transaction(async (tx) => {
          // Transactional row lock on workspace_members prevents concurrent requests
          // from reading the same owed balance and overdrawing.
          const locked = await tx
            .select({ id: workspaceMembers.id })
            .from(workspaceMembers)
            .where(
              and(
                eq(workspaceMembers.workspaceId, workspaceId),
                eq(workspaceMembers.userId, userId),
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

          const balance = (await editorBalances(tx, [userId]))(userId);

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
                eq(editorCompensationProfiles.workspaceId, workspaceId),
                eq(editorCompensationProfiles.userId, userId),
              ),
            )
            .limit(1);

          const [reqRow] = await tx
            .insert(payoutRequests)
            .values({
              id: generateId(),
              workspaceId: workspaceId,
              editorUserId: userId,
              amountCents: request.body.amountCents,
              currency: prof?.currency ?? "USD",
              payoutMethod: request.body.payoutMethod,
              payoutDetails: request.body.payoutDetails,
              note: request.body.note ?? null,
              status: "pending",
            })
            .returning();

          await tx.insert(auditLogs).values({
            id: generateId(),
            workspaceId,
            actorUserId: userId,
            action: "payout.request_submitted",
            targetType: "payout_request",
            targetId: reqRow!.id,
            ...audit,
            metadata: {
              amountCents: reqRow!.amountCents,
              payoutMethod: reqRow!.payoutMethod,
            },
          });

          return reqRow!;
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
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const ref = { kind: "payout_request", id: request.params.requestId } as const;
        const policy = await authz.load({ payoutRequestIds: [ref.id] });
        const decision = authorize(
          policy,
          ref,
          request.body.status === "rejected" ? "payout_reject" : "payout_settle",
        );
        // A request in the wrong state goes on to the command, which answers with
        // the current row (§6.6). A read-only workspace is refused here (§5.7).
        if (!decision.allow && decision.reason !== "state") assertAllowed(decision);

        // §4.4, D13: the payout machine decides; audited in the same transaction.
        const updated = await payoutCommands.review(repo, {
          requestId: ref.id,
          to: request.body.status,
          expectedRowVersion: request.body.expectedRowVersion,
          externalReference: request.body.externalReference,
          note: request.body.note,
          actor: domainActorFor(authz.actor, {
            payoutRequesterId: policy.payoutRequests.get(ref.id)!.requesterId,
          })!,
          workspaceStatus: policy.workspace.status,
          audit: {
            actorUserId: actorUserId(authz.actor)!,
            ipAddress: getClientIp(request),
            userAgent: getUserAgent(request),
          },
        });

        return { request: updated };
      },
    );
  };
}
