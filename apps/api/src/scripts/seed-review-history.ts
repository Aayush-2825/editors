/**
 * The hero film's closed review history (ARCHITECTURE §7.4):
 *  - v1: internal request, changes requested; superseded when v2 arrived (D7).
 *  - v2: internal request approved, then a final client request approved by the
 *    client (rule ANY, so the assigned guest never had to decide).
 * It stops at `approved`: nothing is delivered and no earning is recorded.
 *
 * Same exception as `seed.ts`: rows are written directly, without authorization,
 * audit or outbox. Every status is still the result of a `@repo/domain`
 * transition, so the history cannot hold a state the product could not reach.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  comments,
  deliverables,
  eq,
  generateId,
  guestIdentities,
  guestSessions,
  reviewDecisions,
  reviewRequestReviewers,
  projects,
  reviewRequests,
  shareLinks,
  versions,
  type ScopedRepository,
} from "@repo/db";
import {
  completionCommand,
  evaluateRule,
  reviewRequestMachine,
  SYSTEM_ACTOR,
  versionReviewMachine,
  type VersionReviewCommand,
  type VersionReviewContext,
  type VersionReviewStatus,
} from "@repo/domain";
import type {
  DecidedByKind,
  ReviewDecisionValue,
  ReviewRequestStatusBefore,
  ReviewStageValue,
} from "@repo/shared";
import { createComment } from "../commands/comments.js";
import { guestIdentityFor } from "../commands/guests.js";
import { SEED_REVIEW, type SeedUserKey } from "./seed-data.js";

const HOUR_MS = 60 * 60 * 1000;

export interface SeedReviewInput {
  workspaceId: string;
  projectId: string;
  deliverableId: string;
  userIds: Record<SeedUserKey, string>;
  /** Frame rate of the seeded clips; comments are stored by frame. */
  fps: number;
  v1: { id: string; uploadedAt: Date };
  v2: { id: string; uploadedAt: Date };
}

type Reviewer = { userId: string } | { guestEmail: string };

const moveVersion = (
  from: VersionReviewStatus,
  command: VersionReviewCommand,
  context: VersionReviewContext = {},
) =>
  versionReviewMachine.transition({
    from,
    command,
    actor: SYSTEM_ACTOR,
    context: { processingStatus: "ready", ...context },
  }).to;

/** A request that the first reviewer's decision completes (rule ANY, D3). */
async function closedRequest(
  tx: ScopedRepository,
  input: SeedReviewInput,
  request: {
    versionId: string;
    stage: ReviewStageValue;
    isFinal: boolean;
    statusBefore: ReviewRequestStatusBefore;
    requestedBy: string;
    openedAt: Date;
    reviewers: [Reviewer, ...Reviewer[]];
    decision: {
      value: ReviewDecisionValue;
      by: { kind: DecidedByKind; id: string };
      at: Date;
      reason?: string;
    };
  },
) {
  const { workspaceId } = input;
  const requestId = generateId();
  const seats = request.reviewers.map((reviewer) => ({ id: generateId(), ...reviewer }));
  const decider = seats[0]!;

  const outcome = evaluateRule(
    "ANY",
    seats.map((seat) => ({ id: seat.id, eligible: true })),
    [{ reviewerId: decider.id, decision: request.decision.value }],
  );
  const { to: status } = reviewRequestMachine.transition({
    from: "open",
    command: completionCommand(outcome.outcome)!,
    actor: SYSTEM_ACTOR,
  });

  const [company] = await tx.select({ clientId: projects.clientId }).from(projects).where(eq(projects.id, input.projectId));
  await tx.insert(reviewRequests).values({
    id: requestId,
    workspaceId,
    projectId: input.projectId,
    clientId: company!.clientId,
    deliverableId: input.deliverableId,
    versionId: request.versionId,
    stage: request.stage,
    isFinal: request.isFinal,
    status,
    statusBefore: request.statusBefore,
    requestedBy: request.requestedBy,
    closedAt: request.decision.at,
    createdAt: request.openedAt,
    updatedAt: request.decision.at,
  });
  for (const seat of seats) {
    const decided = seat.id === decider.id;
    await tx.insert(reviewRequestReviewers).values({
      ...seat,
      workspaceId,
      requestId,
      state: !decided
        ? "pending"
        : request.decision.value === "approve"
          ? "approved"
          : "changes_requested",
      createdAt: request.openedAt,
      updatedAt: decided ? request.decision.at : request.openedAt,
    });
  }
  await tx.insert(reviewDecisions).values({
    id: generateId(),
    workspaceId,
    requestId,
    reviewerId: decider.id,
    decision: request.decision.value,
    reason: request.decision.reason ?? null,
    decidedByKind: request.decision.by.kind,
    decidedById: request.decision.by.id,
    createdAt: request.decision.at,
  });
}

export async function seedReviewHistory(repo: ScopedRepository, input: SeedReviewInput) {
  const { workspaceId, userIds, v1, v2 } = input;
  const after = (from: Date, hours: number) => new Date(from.getTime() + hours * HOUR_MS);

  await repo.transaction(async (tx) => {
    const say = async (
      versionId: string,
      author: Parameters<typeof createComment>[1]["author"],
      note: { text: string; atMs: number },
      at: Date,
      parentId?: string,
    ) => {
      const { comment } = await createComment(tx, {
        subject: { kind: "version", id: versionId },
        author,
        body: note.text,
        frame: Math.round((note.atMs * input.fps) / 1000),
        parentId,
        silent: true,
      });
      await tx
        .update(comments)
        .set({ createdAt: at, updatedAt: at })
        .where(eq(comments.id, comment.id));
      return comment.id;
    };
    const pm = { kind: "staff", userId: userIds.pm, mayChooseAudience: true } as const;
    const editor = { kind: "staff", userId: userIds.editor, mayChooseAudience: false } as const;

    // v1: internal review sends it back.
    const note = await say(v1.id, pm, SEED_REVIEW.comments.v1Note, after(v1.uploadedAt, 4));
    await say(v1.id, editor, SEED_REVIEW.comments.v1Reply, after(v1.uploadedAt, 6), note);
    await closedRequest(tx, input, {
      versionId: v1.id,
      stage: "internal",
      isFinal: false,
      statusBefore: "draft",
      requestedBy: userIds.editor,
      openedAt: after(v1.uploadedAt, 2),
      reviewers: [{ userId: userIds.pm }],
      decision: {
        value: "request_changes",
        by: { kind: "member", id: userIds.pm },
        at: after(v1.uploadedAt, 5),
        reason: SEED_REVIEW.changesReason,
      },
    });
    let v1Status = moveVersion("draft", "open_internal_review");
    v1Status = moveVersion(v1Status, "request_changes");
    v1Status = moveVersion(v1Status, "supersede");

    // v2: internal approval, then the final client review.
    await closedRequest(tx, input, {
      versionId: v2.id,
      stage: "internal",
      isFinal: false,
      statusBefore: "draft",
      requestedBy: userIds.editor,
      openedAt: after(v2.uploadedAt, 1),
      reviewers: [{ userId: userIds.pm }],
      decision: {
        value: "approve",
        by: { kind: "member", id: userIds.pm },
        at: after(v2.uploadedAt, 3),
      },
    });
    let v2Status = moveVersion("draft", "open_internal_review");
    v2Status = moveVersion(v2Status, "approve_internal", { stage: "internal", isFinal: false });

    await closedRequest(tx, input, {
      versionId: v2.id,
      stage: "client",
      isFinal: true,
      statusBefore: "internal_approved",
      requestedBy: userIds.pm,
      openedAt: after(v2.uploadedAt, 5),
      reviewers: [{ userId: userIds.client }, { guestEmail: SEED_REVIEW.guest.email }],
      decision: {
        value: "approve",
        by: { kind: "client", id: userIds.client },
        at: after(v2.uploadedAt, 8),
      },
    });
    v2Status = moveVersion(v2Status, "open_client_review");
    v2Status = moveVersion(v2Status, "approve_final", { isFinal: true });

    // The guest's way in. The token is thrown away, so the link cannot be opened.
    const shareLinkId = generateId();
    await tx.insert(shareLinks).values({
      id: shareLinkId,
      workspaceId,
      tokenHash: createHash("sha256").update(randomBytes(24)).digest("hex"),
      scopeType: "deliverable",
      mode: "review",
      deliverableId: input.deliverableId,
      label: SEED_REVIEW.shareLinkLabel,
      canComment: true,
      canApprove: true,
      createdById: userIds.pm,
      createdAt: after(v2.uploadedAt, 5),
    });
    // A guest's note is written from a session: one that ends with the seed.
    const identity = await guestIdentityFor(tx, workspaceId, { shareLinkId, ...SEED_REVIEW.guest });
    const sessionId = generateId();
    await tx.insert(guestSessions).values({
      id: sessionId,
      workspaceId,
      shareLinkId,
      guestIdentityId: identity.id,
      displayName: SEED_REVIEW.guest.name,
      tokenHash: createHash("sha256").update(randomBytes(24)).digest("hex"),
      expiresAt: new Date(Date.now() + HOUR_MS),
    });
    await say(
      v2.id,
      { kind: "guest", shareLinkId, sessionId, ...SEED_REVIEW.guest },
      SEED_REVIEW.comments.guest,
      after(v2.uploadedAt, 6),
    );
    await tx.update(guestSessions).set({ revokedAt: new Date() }).where(eq(guestSessions.id, sessionId));
    await tx
      .update(guestIdentities)
      .set({
        verifiedAt: after(v2.uploadedAt, 6),
        lastSeenAt: after(v2.uploadedAt, 6),
        createdAt: after(v2.uploadedAt, 6),
      })
      .where(eq(guestIdentities.shareLinkId, shareLinkId));
    await say(
      v2.id,
      { kind: "client", userId: userIds.client },
      SEED_REVIEW.comments.client,
      after(v2.uploadedAt, 7),
    );

    await tx.update(versions).set({ reviewStatus: v1Status }).where(eq(versions.id, v1.id));
    await tx
      .update(versions)
      .set({ reviewStatus: v2Status, isClientVisible: true })
      .where(eq(versions.id, v2.id));
    await tx
      .update(deliverables)
      .set({ status: v2Status, currentVersionId: v2.id })
      .where(eq(deliverables.id, input.deliverableId));
  });
}
