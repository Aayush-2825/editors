/**
 * Review requests (ARCHITECTURE §4.2, F3, F5): request, decide, cancel, amend.
 * Each route authorizes, then runs one command in one transaction. Members get
 * the staff projection; clients and guests get only their version's status.
 */
import type { AppAuth } from "@repo/auth";
import { actorUserId, authorize, deny, isManager, type PolicyContext, type PolicyRefs } from "@repo/authz";
import type { ShareTokens, SubjectKind } from "@repo/commands";
import type { Database } from "@repo/db";
import {
  amendReviewersSchema,
  cancelReviewRequestSchema,
  createReviewRequestSchema,
  decideReviewRequestSchema,
  reviewerCandidatesQuerySchema,
  sendToClientSchema,
  type ReviewDecisionValue,
} from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { reviews } from "../commands/reviews.js";
import { sendToClient, type SentToClient } from "../commands/send-to-client.js";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import { idempotently } from "../lib/idempotency.js";
import { hashPasscode } from "../lib/passcode.js";
import { shareLinkUrl } from "../lib/share-url.js";
import { getClientIp, getUserAgent } from "../middleware/auth-tenant.js";
import {
  assertAllowed,
  AuthzDeniedError,
  requireRequestAuthz,
  type RequestAuthz,
} from "../middleware/authz.js";

export interface ReviewRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  shareTokens: ShareTokens;
}

/** What can be reviewed: where its versions are in the API, and where its facts are in the policy. */
const SUBJECTS: Record<SubjectKind, { path: string; refs: (id: string) => PolicyRefs; isArchived: (policy: PolicyContext, id: string) => boolean }> = {
  version: {
    path: "videos/versions",
    refs: (id) => ({ versionIds: [id] }),
    isArchived: (policy, id) => policy.deliverables.get(policy.versions.get(id)!.deliverableId)!.isArchived,
  },
  script_version: {
    path: "script-versions",
    refs: (id) => ({ scriptVersionIds: [id] }),
    isArchived: (policy, id) => policy.scripts.get(policy.scriptVersions.get(id)!.scriptId)!.isArchived,
  },
  storyboard_version: {
    path: "storyboard-versions",
    refs: (id) => ({ storyboardVersionIds: [id] }),
    isArchived: (policy, id) => policy.storyboards.get(policy.storyboardVersions.get(id)!.storyboardId)!.isArchived,
  },
};

/**
 * Before the idempotency claim: may this caller see the request, and is their
 * role one that ever decides? `view` first (404 for what they cannot see).
 */
export async function authorizeDecisionAccess(authz: RequestAuthz, requestId: string) {
  const policy = await authz.load({ requestIds: [requestId] });
  authz.assert(policy, { kind: "review_request", id: requestId }, "view");
  const { actor } = authz;
  // Editors and scriptwriters never decide, open or closed (§5.5 #2).
  if (actor.kind === "member" && !isManager(actor)) throw new AuthzDeniedError(deny("role"));
  return policy;
}

/**
 * Inside the claim, so that a retry of a decision that closed its own request
 * replays instead of answering REQUEST_CLOSED: a closed or replaced request
 * (409), then the version's decide rules (§5.5, D10).
 */
export function assertDecidable(
  authz: RequestAuthz,
  policy: Awaited<ReturnType<typeof authorizeDecisionAccess>>,
  requestId: string,
  decision: ReviewDecisionValue,
) {
  const fact = policy.reviewRequests.get(requestId)!;
  const subject =
    fact.versionId !== null
      ? ({ kind: "version", id: fact.versionId } as const)
      : fact.scriptVersionId
        ? ({ kind: "script_version", id: fact.scriptVersionId } as const)
        : ({ kind: "storyboard_version", id: fact.storyboardVersionId! } as const);
  // A stale tab names an older request of the same version: it is closed, whatever is open now.
  if (fact.status !== "open" || policy.openRequestByVersion.get(subject.id)?.id !== requestId) {
    throw new AuthzDeniedError(deny("state", "REQUEST_CLOSED"));
  }
  authz.assert(policy, subject, decision === "approve" ? "approve" : "request_changes");
}

type ClientReviewStatus = "awaiting_review" | "changes_requested" | "approved";

/** What a client or guest sees of the version after a decision: no seats, no internal state. */
export function externalStatus(requestStatus: string, versionStatus: string): ClientReviewStatus {
  if (versionStatus === "approved") return "approved";
  if (requestStatus === "changes_requested") return "changes_requested";
  return "awaiting_review";
}

export function createReviewRoutes(deps: ReviewRoutesDeps): FastifyPluginAsyncZod {
  return async (app) => {
    for (const kind of ["version", "script_version", "storyboard_version"] as const) {
      const { path, refs, isArchived } = SUBJECTS[kind];
      // Who the picker may offer (B3a). Allowed to whoever could open a request of
      // this stage, or amend the open one of the same stage.
      app.get(
        `/api/v1/workspace/${path}/:versionId/reviewer-candidates`,
        {
          schema: {
            params: z.object({ versionId: z.string().min(1) }),
            querystring: reviewerCandidatesQuerySchema,
          },
        },
        async (request) => {
          const authz = await requireRequestAuthz(deps, request);
          const { stage } = request.query;
          const ref = { kind, id: request.params.versionId };
          const policy = await authz.load(refs(ref.id));
          authz.assert(policy, ref, "view");
          const mayRequest = authorize(policy, ref, stage === "internal" ? "request_review_internal" : "request_review_client");
          // Nobody can be asked about archived work: the command answers 404.
          const archived = isArchived(policy, ref.id);
          if (!mayRequest.allow && !(mayRequest.reason === "state" && archived)) {
            const open = policy.openRequestByVersion.get(ref.id);
            // The stages must match: an internal requester never reads the client's people.
            if (open?.stage !== stage) assertAllowed(mayRequest);
            else authz.assert(policy, { kind: "review_request", id: open.id }, "amend_reviewers");
          }
          return { candidates: await reviews.reviewerCandidates(authz.repo, kind, ref.id, stage) };
        },
      );

      app.post(
        `/api/v1/workspace/${path}/:versionId/review-requests`,
        {
          schema: {
            params: z.object({ versionId: z.string().min(1) }),
            body: createReviewRequestSchema,
          },
        },
        async (request, reply) => {
          const authz = await requireRequestAuthz(deps, request);
          const { repo, actor } = authz;
          const ref = { kind, id: request.params.versionId };
          const policy = await authz.load(refs(ref.id));
          const decision = authorize(
            policy,
            ref,
            request.body.stage === "internal" ? "request_review_internal" : "request_review_client",
          );
          // A version in the wrong state goes on to the command, which checks the
          // caller's copy first and answers with the current row (§6.6).
          if (!decision.allow && decision.reason !== "state") assertAllowed(decision);
          // Showing the version to the client is its own right, whoever may ask for the review (Q2).
          if (request.body.makeClientVisible) {
            const reveal = authorize(policy, ref, "set_client_visible");
            if (!reveal.allow && reveal.reason !== "state") assertAllowed(reveal);
          }

          return idempotently(repo, request, reply, actorUserId(actor)!, (complete) =>
            reviews.requestReview(repo, {
              kind,
              versionId: ref.id,
              body: request.body,
              actor,
              workspaceStatus: policy.workspace.status,
              audit: { actorUserId: actorUserId(actor), ipAddress: getClientIp(request), userAgent: getUserAgent(request) },
              complete,
            }),
          );
        },
      );
    }

    app.post(
      "/api/v1/workspace/videos/versions/:versionId/send-to-client",
      { schema: { params: z.object({ versionId: z.string().min(1) }), body: sendToClientSchema } },
      async (request, reply) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo, actor } = authz;
        const { body } = request;
        const ref = { kind: "version", id: request.params.versionId } as const;
        const policy = await authz.load({ versionIds: [ref.id] });
        const decision = authorize(policy, ref, "send_to_client");
        // As above: a wrong state is the command's to answer, with the current row.
        if (!decision.allow && decision.reason !== "state") assertAllowed(decision);
        if (body.guestEmails.length > 0) {
          authz.assert(policy, { kind: "deliverable", id: policy.versions.get(ref.id)!.deliverableId }, "share_link_create");
        }
        if (body.clientUserIds.length + body.guestEmails.length === 0) {
          throw new ApiHttpError(422, "CLIENT_RECIPIENT_REQUIRED", "Choose a client contact or add an email address.");
        }

        return idempotently(
          repo,
          request,
          reply,
          actorUserId(actor)!,
          async (complete) =>
            sendToClient(repo, {
              versionId: ref.id,
              body,
              passcode: body.link.passcode && body.guestEmails.length > 0 ? await hashPasscode(body.link.passcode) : null,
              tokens: deps.shareTokens,
              actor,
              workspaceStatus: policy.workspace.status,
              audit: { actorUserId: actorUserId(actor), ipAddress: getClientIp(request), userAgent: getUserAgent(request) },
              complete,
            }),
          201,
          // The address opens the link, so the stored answer names only the key it is written with.
          async (stored) => {
            const { shareLink, ...sent } = stored as SentToClient;
            if (!shareLink) return { ...sent, shareLink };
            const { tokenKeyId, ...link } = shareLink;
            // Null only on a retry, when the key was taken away since: the send itself stands.
            const url = deps.shareTokens.token(link.id, tokenKeyId) === null ? null : await shareLinkUrl(repo, deps, { id: link.id, tokenKeyId });
            return { ...sent, shareLink: { ...link, url } };
          },
          body.link.passcode ? { ...body, link: { ...body.link, passcode: deps.shareTokens.passcodeMark(body.link.passcode) } } : body,
        );
      },
    );

    app.post(
      "/api/v1/workspace/review-requests/:requestId/decisions",
      {
        schema: {
          params: z.object({ requestId: z.string().min(1) }),
          body: decideReviewRequestSchema,
        },
      },
      async (request, reply) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo, actor } = authz;
        const policy = await authorizeDecisionAccess(authz, request.params.requestId);
        const staff = actor.kind === "member";
        const project = (full: Awaited<ReturnType<typeof reviews.decide>>): object =>
          staff
            ? full
            : { version: { id: full.version.id, reviewStatus: externalStatus(full.reviewRequest.status, full.version.reviewStatus) } };

        return idempotently(repo, request, reply, actorUserId(actor)!, async (complete) => {
          assertDecidable(authz, policy, request.params.requestId, request.body.decision);
          const full = await reviews.decide(repo, {
            requestId: request.params.requestId,
            decision: request.body.decision,
            reason: request.body.reason,
            expectedRowVersion: request.body.expectedRowVersion,
            actor,
            workspaceStatus: policy.workspace.status,
            audit: { actorUserId: actorUserId(actor), ipAddress: getClientIp(request), userAgent: getUserAgent(request) },
            complete: (tx, body) => complete(tx, project(body as Awaited<ReturnType<typeof reviews.decide>>)),
          });
          return project(full);
        });
      },
    );

    app.post(
      "/api/v1/workspace/review-requests/:requestId/cancel",
      {
        schema: {
          params: z.object({ requestId: z.string().min(1) }),
          body: cancelReviewRequestSchema,
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo, actor } = authz;
        const ref = { kind: "review_request", id: request.params.requestId } as const;
        const policy = await authz.load({ requestIds: [ref.id] });
        const decision = authorize(policy, ref, "cancel_request");
        if (!decision.allow && decision.reason !== "state") assertAllowed(decision);
        return reviews.cancel(repo, {
          requestId: ref.id,
          expectedRowVersion: request.body.expectedRowVersion,
          reason: request.body.reason,
          actor,
          workspaceStatus: policy.workspace.status,
          audit: { actorUserId: actorUserId(actor), ipAddress: getClientIp(request), userAgent: getUserAgent(request) },
        });
      },
    );

    app.patch(
      "/api/v1/workspace/review-requests/:requestId/reviewers",
      {
        schema: {
          params: z.object({ requestId: z.string().min(1) }),
          body: amendReviewersSchema,
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo, actor } = authz;
        const ref = { kind: "review_request", id: request.params.requestId } as const;
        const policy = await authz.load({ requestIds: [ref.id] });
        const decision = authorize(policy, ref, "amend_reviewers");
        if (!decision.allow && decision.reason !== "state") assertAllowed(decision);
        return reviews.amendReviewers(repo, {
          requestId: ref.id,
          body: request.body,
          actor,
          workspaceStatus: policy.workspace.status,
          audit: { actorUserId: actorUserId(actor), ipAddress: getClientIp(request), userAgent: getUserAgent(request) },
        });
      },
    );
  };
}
