/**
 * Review commands (ARCHITECTURE §4.2, §6.6): request, decide, cancel, amend
 * and seat reconciliation. Callers authorize first. Each command locks in the
 * one global order of §6.6 (seat users' member and grant rows and the project
 * first where it gives out seats, then deliverable → request → version → task), checks the caller's copy,
 * runs the `@repo/domain` machines, writes through `updateVersioned` and
 * audits, all in one transaction. The shared engine lives in `@repo/commands`; what
 * depends on the kind of thing under review is asked of its subject (`subjectOf`).
 */
import { cachedGrants, deny, domainActorFor, inLinkScope, loadActor, loadSeatCandidates, seatEligible, type Actor, type GuestActor } from "@repo/authz";
import {
  appendEvent,
  closeRequestUndecided,
  completeRequest,
  eventActorOf,
  evaluateRequest,
  lockReviewChain,
  ReviewNotFoundError,
  subjectOf,
  writeReviewAudit,
  type ReviewChain,
  type RequestRow,
  type VersionRow,
} from "@repo/commands";
import {
  and,
  clientProjectAccess,
  coalesceNow,
  comments,
  notifications,
  deliverables,
  eq,
  generateId,
  inArray,
  isNotNull,
  isNull,
  not,
  projects,
  reviewDecisions,
  reviewRequestReviewers,
  reviewRequests,
  users,
  versions,
  workspaceMembers,
  type ScopedRepository,
} from "@repo/db";
import { reviewRequestMachine, SYSTEM_ACTOR, versionReviewMachine } from "@repo/domain";
import type {
  AmendReviewersInput,
  CreateReviewRequestInput,
  ReviewDecisionValue,
  ReviewerInput,
  ReviewStageValue,
  StaffReviewDecisionView,
  StaffReviewRequestView,
  StaffReviewerView,
  WorkspaceStatus,
} from "@repo/shared";
import { ApiHttpError } from "../lib/errors.js";
import { guestSessionRequired } from "../lib/guest-cookie.js";
import { AuthzDeniedError } from "../middleware/authz.js";
import { lockGuestSession } from "./guests.js";
import { lockProjectsOf } from "./project-locks.js";
import { assertFresh, assertWritableFor, type AuditSource } from "./support.js";

type Complete = (tx: ScopedRepository, body: object) => Promise<void>;

const REVIEWER_CAP = 20;

const notFound = (what: string) => new ApiHttpError(404, "NOT_FOUND", `${what} not found.`);

/** The package's missing-row error, answered as the 404 the route would give. */
async function translated<T>(what: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ReviewNotFoundError) throw notFound(what);
    throw error;
  }
}

const versionRef = (row: Pick<VersionRow, "id" | "reviewStatus" | "rowVersion">) => ({
  id: row.id,
  reviewStatus: row.reviewStatus,
  rowVersion: row.rowVersion,
});

const requestRef = (row: Pick<RequestRow, "id" | "status" | "rowVersion">) => ({
  id: row.id,
  status: row.status,
  rowVersion: row.rowVersion,
});

/** The staff projection of one request with its seats (§5.10). Never sent to clients. */
export async function loadRequestView(tx: ScopedRepository, requestId: string): Promise<StaffReviewRequestView> {
  const [row] = await tx
    .select({ request: reviewRequests, requesterName: users.name })
    .from(reviewRequests)
    .innerJoin(users, eq(users.id, reviewRequests.requestedBy))
    .where(eq(reviewRequests.id, requestId))
    .limit(1);
  // This view is a video's; a script's request gets its own (W5).
  const versionId = row?.request.versionId;
  if (!row || !versionId) throw notFound("Review request");
  const seats = await tx
    .select({
      seat: reviewRequestReviewers,
      name: users.name,
      role: workspaceMembers.role,
    })
    .from(reviewRequestReviewers)
    .leftJoin(users, eq(users.id, reviewRequestReviewers.userId))
    .leftJoin(workspaceMembers, eq(workspaceMembers.userId, reviewRequestReviewers.userId))
    .where(eq(reviewRequestReviewers.requestId, requestId))
    .orderBy(reviewRequestReviewers.createdAt, reviewRequestReviewers.id);
  const { request } = row;
  const reviewers: StaffReviewerView[] = seats.map(({ seat, name, role }) => ({
    id: seat.id,
    kind: seat.userId ? "user" : "guest",
    userId: seat.userId,
    guestEmail: seat.guestEmail,
    name: name ?? seat.guestEmail ?? "",
    role: role ?? null,
    state: seat.state,
  }));
  return {
    id: request.id,
    versionId,
    stage: request.stage,
    rule: request.rule,
    isFinal: request.isFinal,
    status: request.status,
    message: request.message,
    dueAt: request.dueAt ? request.dueAt.toISOString() : null,
    requestedBy: { id: request.requestedBy, name: row.requesterName },
    reviewers,
    rowVersion: request.rowVersion,
  };
}

/** Every decision of every request of a version, oldest first, as staff see it. One query. */
export async function loadDecisions(tx: ScopedRepository, versionId: string): Promise<StaffReviewDecisionView[]> {
  // Members and clients decide as users; a guest's name is kept on the decision.
  const signedIn = inArray(reviewDecisions.decidedByKind, ["member", "client"]);
  const rows = await tx
    .select({
      decision: reviewDecisions,
      stage: reviewRequests.stage,
      userName: users.name,
      role: workspaceMembers.role,
    })
    .from(reviewDecisions)
    .innerJoin(reviewRequests, eq(reviewRequests.id, reviewDecisions.requestId))
    .leftJoin(users, and(eq(users.id, reviewDecisions.decidedById), signedIn))
    .leftJoin(workspaceMembers, and(eq(workspaceMembers.userId, reviewDecisions.decidedById), signedIn))
    .where(eq(reviewRequests.versionId, versionId))
    .orderBy(reviewDecisions.createdAt, reviewDecisions.id);
  return rows.map(({ decision, stage, userName, role }) => ({
    requestId: decision.requestId,
    stage,
    decision: decision.decision,
    reason: decision.reason,
    by: { name: userName ?? decision.guestName ?? "Reviewer", role: role ?? null, kind: decision.decidedByKind },
    createdAt: decision.createdAt.toISOString(),
  }));
}

/** The open request of a version as staff see it, or null. */
export async function loadOpenRequestView(tx: ScopedRepository, versionId: string) {
  const [open] = await tx
    .select({ id: reviewRequests.id })
    .from(reviewRequests)
    .where(and(eq(reviewRequests.versionId, versionId), eq(reviewRequests.status, "open")))
    .limit(1);
  return open ? loadRequestView(tx, open.id) : null;
}

/** The people a new request of `stage` on this version would accept (B3a). Authorize first. */
export async function reviewerCandidates(repo: ScopedRepository, versionId: string, stage: ReviewStageValue) {
  const [row] = await repo
    .select({ uploadedBy: versions.uploadedBy, projectId: deliverables.projectId, clientId: projects.clientId })
    .from(versions)
    .innerJoin(deliverables, eq(deliverables.id, versions.deliverableId))
    .innerJoin(projects, eq(projects.id, deliverables.projectId))
    .where(
      and(
        eq(versions.id, versionId),
        isNull(versions.deletedAt),
        isNull(deliverables.deletedAt),
        // Nothing can be asked of an archived video or in an archived project.
        eq(deliverables.isArchived, false),
        not(eq(projects.status, "archived")),
      ),
    )
    .limit(1);
  if (!row) throw notFound("Version");
  return loadSeatCandidates(repo, {
    stage,
    projectId: row.projectId,
    projectClientId: row.clientId,
    uploadedBy: row.uploadedBy,
  });
}

interface SeatInput {
  readonly userId: string | null;
  readonly guestEmail: string | null;
}

async function projectClientIdOf(tx: ScopedRepository, projectId: string): Promise<string | null> {
  const [project] = await tx.select({ clientId: projects.clientId }).from(projects).where(eq(projects.id, projectId)).limit(1);
  return project?.clientId ?? null;
}

/** What `lockSeatContext` read under its locks; seats are judged on this and nothing newer. */
interface SeatContext {
  readonly projectClientId: string | null;
  readonly projectArchived: boolean;
  /** Seat holders with no live account (deleted or anonymised): never eligible. */
  readonly gone: ReadonlySet<string>;
}

const userIdsOf = (reviewers: readonly ReviewerInput[]) =>
  reviewers.flatMap((reviewer) => ("userId" in reviewer ? [reviewer.userId] : []));

/**
 * First step of every command that gives out seats (ARCHITECTURE §6.6, lock order):
 * the seat users' membership rows, their client grants, their `users` rows and the
 * project, all FOR SHARE and in ascending id order, BEFORE the deliverable chain.
 * A demotion, removal, un-grant, account deletion or client change then either
 * waits for this transaction (and reconciles the seat it finds when it commits) or
 * commits first and is what the seat is judged on. They hold these rows while
 * they reconcile, so taking them after the deliverable lock would deadlock.
 */
async function lockSeatContext(
  tx: ScopedRepository,
  input: { readonly projectId: string; readonly userIds: readonly string[] },
): Promise<SeatContext> {
  const userIds = [...new Set(input.userIds)].sort();
  const gone = new Set<string>();
  if (userIds.length > 0) {
    const members = await tx
      .select({ id: workspaceMembers.id })
      .from(workspaceMembers)
      .where(inArray(workspaceMembers.userId, userIds))
      .orderBy(workspaceMembers.id)
      .for("share");
    if (members.length > 0) {
      await tx
        .select({ id: clientProjectAccess.id })
        .from(clientProjectAccess)
        .where(inArray(clientProjectAccess.memberId, members.map((member) => member.id)))
        .orderBy(clientProjectAccess.id)
        .for("share");
    }
    // `users` is global: it is reached through the membership row, and only its rows are locked.
    const accounts = await tx
      .select({ id: users.id, deletedAt: users.deletedAt })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(inArray(workspaceMembers.userId, userIds))
      .orderBy(users.id)
      .for("share", { of: users });
    const live = new Set(accounts.filter((account) => account.deletedAt === null).map((account) => account.id));
    for (const id of userIds) if (!live.has(id)) gone.add(id);
  }
  const [project] = await tx
    .select({ clientId: projects.clientId, status: projects.status })
    .from(projects)
    .where(eq(projects.id, input.projectId))
    .limit(1)
    .for("share");
  return { projectClientId: project?.clientId ?? null, projectArchived: project?.status === "archived", gone };
}

/** The deliverable's project cannot change while we hold its lock; if it did before, start again. */
function assertProjectUnchanged(locked: string, expected: string) {
  if (locked !== expected) {
    throw new ApiHttpError(409, "PROJECT_CHANGED", "The video moved to another project. Try again.");
  }
}

/**
 * Who may hold a seat (D3, §4.2): owners and PMs on an internal request, never
 * the uploader; clients with a grant on the project, or guests by email, on a
 * client request. Everyone else, anyone with a deleted account, and anyone listed
 * twice, is refused. `context` comes from `lockSeatContext`, taken first.
 */
async function resolveSeats(
  tx: ScopedRepository,
  input: {
    readonly stage: ReviewStageValue;
    readonly projectId: string;
    readonly uploadedBy: string;
    readonly reviewers: readonly ReviewerInput[];
    readonly context: SeatContext;
    readonly alreadySeated?: ReadonlySet<string>;
  },
): Promise<SeatInput[]> {
  const seats: SeatInput[] = [];
  const seen = new Set<string>();
  const refused: string[] = [];
  const { context } = input;
  for (const reviewer of input.reviewers) {
    const key = "userId" in reviewer ? `u:${reviewer.userId}` : `g:${reviewer.guestEmail}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (input.alreadySeated?.has(key)) {
      refused.push(`${key.slice(2)} already has a seat`);
      continue;
    }
    if ("guestEmail" in reviewer) {
      if (input.stage === "client") seats.push({ userId: null, guestEmail: reviewer.guestEmail });
      else refused.push(`${reviewer.guestEmail} cannot review internally`);
      continue;
    }
    const actor = context.gone.has(reviewer.userId) ? null : await loadActor(tx, { userId: reviewer.userId });
    const eligible = seatEligible({
      actor,
      grantedProjectIds: actor ? (cachedGrants(actor)?.memberProjectIds ?? null) : null,
      stage: input.stage,
      projectId: input.projectId,
      projectClientId: context.projectClientId,
      uploadedBy: input.uploadedBy,
    });
    if (eligible) seats.push({ userId: reviewer.userId, guestEmail: null });
    else refused.push(`${reviewer.userId} cannot review at the ${input.stage} stage`);
  }
  if (refused.length > 0) {
    throw new ApiHttpError(422, "REVIEWER_NOT_ELIGIBLE", `Not eligible: ${refused.join("; ")}.`);
  }
  return seats;
}

function seatRows(requestId: string, seats: readonly SeatInput[]) {
  return seats.map((seat) => ({
    id: generateId(),
    requestId,
    userId: seat.userId,
    guestEmail: seat.guestEmail,
  }));
}

export interface RequestReviewInput {
  readonly versionId: string;
  readonly body: CreateReviewRequestInput;
  readonly actor: Actor;
  readonly workspaceStatus: WorkspaceStatus;
  readonly audit: AuditSource;
  readonly complete?: Complete;
}

/** What a command that opens a review as one of its steps adds to the same transaction. */
export interface AroundRequest<Held, Extra extends object> {
  /** After the seat holders and the project, before the deliverable: locks that sort between them. */
  readonly before: (tx: ScopedRepository, video: { readonly projectId: string; readonly deliverableId: string }) => Promise<Held>;
  /** On the locked rows, before anything else is judged. */
  readonly check: (chain: ReviewChain) => void;
  /** With the request open. What it returns is added to the response. */
  readonly after: (tx: ScopedRepository, opened: { readonly chain: ReviewChain; readonly requestId: string; readonly held: Held }) => Promise<Extra>;
}

/** `reviews.request` (§4.2): opens a request, moves the version, deliverable and task. */
/**
 * The version is on its way to the client: "Ready to send to the client" is done
 * for everyone who was told. An item already put away keeps its times.
 */
async function putAwayReadyItems(tx: ScopedRepository, versionId: string): Promise<void> {
  await tx
    .update(notifications)
    .set({ readAt: coalesceNow(notifications.readAt), archivedAt: coalesceNow(notifications.archivedAt) })
    .where(
      and(
        eq(notifications.type, "send_to_client_ready"),
        eq(notifications.targetType, "review_request"),
        inArray(
          notifications.targetId,
          tx.select({ id: reviewRequests.id }).from(reviewRequests).where(eq(reviewRequests.versionId, versionId)),
        ),
      ),
    );
}

export async function requestReview<Held = void, Extra extends object = object>(
  repo: ScopedRepository,
  input: RequestReviewInput,
  around?: AroundRequest<Held, Extra>,
) {
  const { body, actor } = input;
  if (actor.kind !== "member") throw new AuthzDeniedError(deny("role"));
  const command = body.stage === "internal" ? "open_internal_review" : "open_client_review";
  assertWritableFor(versionReviewMachine, command, input.workspaceStatus);

  // D3: a client request is ANY and final; only managers may choose ALL or final internal.
  const manager = actor.role === "agency_owner" || actor.role === "project_manager";
  const optionsAllowed =
    body.stage === "client"
      ? (body.rule ?? "any") === "any" && (body.isFinal ?? true) === true
      : manager || ((body.rule ?? "any") === "any" && (body.isFinal ?? false) === false);
  if (!optionsAllowed) {
    throw new ApiHttpError(422, "REVIEW_OPTION_NOT_ALLOWED", "That approval rule or final flag is not allowed here.");
  }
  if (body.stage === "internal" && body.makeClientVisible) {
    throw new ApiHttpError(422, "REVIEW_OPTION_NOT_ALLOWED", "An internal review cannot show the version to the client.");
  }
  const rule = body.stage === "client" ? "any" : (body.rule ?? "any");
  const isFinal = body.stage === "client" ? true : (body.isFinal ?? false);

  return translated("Version", () =>
    repo.transaction(async (tx) => {
      // Lock order (§6.6): seat users and project first, then the deliverable chain.
      const [found] = await tx
        .select({ projectId: deliverables.projectId, deliverableId: deliverables.id })
        .from(versions)
        .innerJoin(deliverables, eq(deliverables.id, versions.deliverableId))
        .where(eq(versions.id, input.versionId))
        .limit(1);
      if (!found) throw new ReviewNotFoundError("version");
      const context = await lockSeatContext(tx, { projectId: found.projectId, userIds: userIdsOf(body.reviewers) });
      const held = await around?.before(tx, found);
      const chain = await lockReviewChain(tx, { versionId: input.versionId });
      const { version, deliverable } = chain;
      const subject = subjectOf(chain);
      assertProjectUnchanged(deliverable.projectId, found.projectId);
      around?.check(chain);
      // Archived work is off the table: whoever were asked could not open it.
      if (deliverable.isArchived) throw new ApiHttpError(409, "DELIVERABLE_ARCHIVED", "This video asset is archived.");
      if (context.projectArchived) throw new ApiHttpError(409, "INVALID_TRANSITION", "This project is archived.");
      assertFresh("version", version, body.expectedRowVersion, versionRef);

      const move = versionReviewMachine.transition({
        from: version.reviewStatus,
        command,
        actor: SYSTEM_ACTOR,
        context: subject.openContext(chain),
      });
      // A client seat on a hidden version answers 404 to its holder: refuse, or show it here.
      const reveal = body.stage === "client" && !version.isClientVisible;
      if (reveal && !body.makeClientVisible) {
        throw new ApiHttpError(
          422,
          "CLIENT_VISIBILITY_REQUIRED",
          "The client cannot see this version. Allow it to send it for review.",
        );
      }
      const seats = await resolveSeats(tx, {
        stage: body.stage,
        projectId: deliverable.projectId,
        uploadedBy: subject.madeBy(chain),
        reviewers: body.reviewers,
        context,
      });

      const requestId = generateId();
      const columns = subject.columns(chain);
      await tx.insert(reviewRequests).values({
        id: requestId,
        ...columns,
        stage: body.stage,
        rule,
        isFinal,
        statusBefore: version.reviewStatus as "draft" | "internal_approved",
        requestedBy: actor.userId,
        message: body.message ?? null,
        dueAt: body.dueAt ? new Date(body.dueAt) : null,
      });
      const seatIds = (await tx.insert(reviewRequestReviewers).values(seatRows(requestId, seats)).returning({ id: reviewRequestReviewers.id })).map(
        (seat) => seat.id,
      );
      const updated = await subject.moveVersion(tx, chain, { reviewStatus: move.to, ...(reveal ? { isClientVisible: true } : {}) });
      if (reveal) {
        await writeReviewAudit(tx, input.audit, {
          action: "version.client_visibility_changed",
          targetType: "version",
          targetId: version.id,
          metadata: { before: false, after: true },
        });
      }
      await subject.syncMirror(tx, chain);
      await subject.afterChange(tx, chain, { ...input.audit, cause: "review_requested" });
      await writeReviewAudit(tx, input.audit, {
        action: "review_request.created",
        targetType: "review_request",
        targetId: requestId,
        metadata: {
          stage: body.stage,
          rule,
          isFinal,
          versionId: version.id,
          reviewers: seats.length,
          version: { from: version.reviewStatus, to: move.to },
        },
      });
      await appendEvent(tx, {
        type: "review.requested",
        aggregate: { id: requestId, seq: 0 },
        actor: eventActorOf(input.audit),
        payload: {
          ...subject.ref({ id: requestId }, chain),
          stage: body.stage,
          rule,
          isFinal,
          seatIds,
        },
      });

      if (body.stage === "client") await putAwayReadyItems(tx, version.id);

      const extra = await around?.after(tx, { chain, requestId, held: held as Held });
      const response = {
        reviewRequest: await loadRequestView(tx, requestId),
        version: versionRef(updated),
        task: await subject.task(tx, chain),
        ...(extra as Extra),
      };
      await input.complete?.(tx, response);
      return response;
    }),
  );
}

export interface DecideInput {
  readonly requestId: string;
  readonly decision: ReviewDecisionValue;
  readonly reason?: string;
  /** Checked only when sent (ARCHITECTURE §6.6, A6). */
  readonly expectedRowVersion?: number;
  readonly actor: Actor;
  /** The session a guest decides in; read again here, with its link, under locks. */
  readonly guestSessionId?: string;
  readonly workspaceStatus: WorkspaceStatus;
  readonly audit: AuditSource;
  readonly complete?: Complete;
}

/**
 * What let a guest in may have ended since: the link revoked, expired or no longer
 * allowed to approve, the session ended. Held FOR SHARE until the decision commits,
 * ahead of the review chain (B6-PLAN §4). Returns the link, whose scope is checked once
 * the video is locked, and the name typed in the session.
 */
async function assertGuestMayDecide(tx: ScopedRepository, actor: GuestActor, sessionId = "") {
  const { link, session } = await lockGuestSession(tx, { shareLinkId: actor.shareLinkId, sessionId }, "share");
  if (session.guestIdentityId !== actor.guestId) throw guestSessionRequired();
  if (link.mode !== "review" || !link.canApprove) throw new AuthzDeniedError(deny("link_permission"));
  if (session.verifiedAt === null) throw new AuthzDeniedError(deny("email_unverified"));
  return { link, name: session.displayName };
}

/** `reviews.decide` (§4.2): records the decision, then the rule decides whether the request closes. */
export async function decide(repo: ScopedRepository, input: DecideInput) {
  const { actor } = input;
  if (actor.kind !== "member" && actor.kind !== "client" && actor.kind !== "guest") {
    throw new AuthzDeniedError(deny("role"));
  }
  const decidedBy =
    actor.kind === "guest"
      ? { kind: "guest" as const, id: actor.guestId }
      : { kind: actor.kind, id: actor.userId };

  return translated("Review request", () =>
    repo.transaction(async (tx) => {
      await lockProjectsOf(tx, { requestId: input.requestId });
      const guest = actor.kind === "guest" ? await assertGuestMayDecide(tx, actor, input.guestSessionId) : null;
      const chain = await lockReviewChain(tx, { requestId: input.requestId });
      const { request, version, deliverable } = chain;
      const subject = subjectOf(chain);
      if (!request) throw notFound("Review request");
      // The video may have left the link's folder since the request was let in.
      if (guest && !inLinkScope(guest.link, deliverable)) throw new AuthzDeniedError(deny("visibility"));
      // Read-only workspaces refuse this earlier, in `authorize`; this is the backstop.
      assertWritableFor(null, null, input.workspaceStatus);

      if (request.status !== "open") throw new AuthzDeniedError(deny("state", "REQUEST_CLOSED"));
      if (input.expectedRowVersion !== undefined) {
        assertFresh("review_request", request, input.expectedRowVersion, requestRef);
      }

      const seats = await tx
        .select()
        .from(reviewRequestReviewers)
        .where(eq(reviewRequestReviewers.requestId, request.id));
      const seat = seats.find((candidate) =>
        actor.kind === "guest"
          ? candidate.guestEmail === actor.email.toLowerCase()
          : candidate.userId === actor.userId,
      );
      if (!seat || seat.state === "ineligible") throw new AuthzDeniedError(deny("not_assigned_reviewer"));
      if (seat.state !== "pending") throw new AuthzDeniedError(deny("state", "ALREADY_DECIDED"));

      const reason = input.reason?.trim() || null;
      if (input.decision === "request_changes" && !reason) {
        const own = await tx
          .select({ id: comments.id })
          .from(comments)
          .where(
            and(
              eq(comments.versionId, version.id),
              isNull(comments.deletedAt),
              isNull(comments.resolvedAt),
              // By address, not by session: a comment does not keep its session. Whoever else
              // typed the address can only spare the reviewer from giving a reason.
              actor.kind === "guest"
                ? eq(comments.guestIdentityId, actor.guestId)
                : eq(comments.authorUserId, actor.userId),
            ),
          )
          .limit(1);
        if (own.length === 0) {
          throw new ApiHttpError(
            422,
            "REASON_REQUIRED",
            "Say why, or leave a comment on this version, before requesting changes.",
          );
        }
      }

      const decisionId = generateId();
      const inserted = await tx
        .insert(reviewDecisions)
        .values({
          id: decisionId,
          requestId: request.id,
          reviewerId: seat.id,
          decision: input.decision,
          reason,
          decidedByKind: decidedBy.kind,
          decidedById: decidedBy.id,
          guestName: guest?.name ?? null,
        })
        .onConflictDoNothing()
        .returning();
      if (inserted.length === 0) throw new AuthzDeniedError(deny("state", "ALREADY_DECIDED"));
      await tx
        .update(reviewRequestReviewers)
        .set({
          state: input.decision === "approve" ? "approved" : "changes_requested",
          updatedAt: new Date(),
        })
        .where(eq(reviewRequestReviewers.id, seat.id));

      const { outcome } = await evaluateRequest(tx, request);
      const source = { ...input.audit, eventActor: { kind: decidedBy.kind, id: decidedBy.id } };
      // Both branches below bump the request exactly once (an open request here, or its
      // completion), so the decision carries the request's next event_seq.
      await appendEvent(tx, {
        type: "review.decided",
        aggregate: { id: request.id, seq: request.eventSeq + 1 },
        actor: eventActorOf(source),
        payload: {
          ...subject.ref(request, chain),
          decisionId,
          seatId: seat.id,
          decision: input.decision,
          decidedBy,
          outcome: outcome.outcome,
        },
      });

      let after = version.reviewStatus;
      let response;
      if (outcome.outcome === "open") {
        // Every decision bumps the request (event_seq feeds A8), whether or not it closes.
        const bumped = await tx.updateVersioned(reviewRequests, {
          id: request.id,
          expectedRowVersion: request.rowVersion,
          set: { updatedAt: new Date() },
        });
        response = {
          decision: { id: decisionId, decision: input.decision, reason, createdAt: new Date().toISOString() },
          reviewRequest: await loadRequestView(tx, bumped.id),
          version: versionRef(version),
          task: await subject.task(tx, chain),
        };
      } else {
        const closure = await completeRequest(tx, { ...chain, request }, outcome.outcome, source);
        after = closure.version.reviewStatus;
        response = {
          decision: { id: decisionId, decision: input.decision, reason, createdAt: new Date().toISOString() },
          reviewRequest: await loadRequestView(tx, closure.request.id),
          version: versionRef(closure.version),
          task: closure.task,
        };
      }
      await writeReviewAudit(tx, source, {
        action: "review_request.decided",
        targetType: "review_request",
        targetId: request.id,
        metadata: {
          decision: input.decision,
          decisionId,
          seatId: seat.id,
          decidedBy,
          outcome: outcome.outcome,
          versionId: version.id,
          before: version.reviewStatus,
          after,
        },
      });
      await input.complete?.(tx, response);
      return response;
    }),
  );
}

export interface CancelInput {
  readonly requestId: string;
  readonly expectedRowVersion: number;
  readonly reason?: string;
  readonly actor: Actor;
  readonly workspaceStatus: WorkspaceStatus;
  readonly audit: AuditSource;
}

function domainActorOf(actor: Actor, chain: ReviewChain & { request: RequestRow }) {
  return domainActorFor(actor, {
    request: {
      id: chain.request.id,
      versionId: chain.request.versionId,
      scriptVersionId: chain.request.scriptVersionId,
      stage: chain.request.stage,
      status: chain.request.status,
      requestedBy: chain.request.requestedBy,
      reviewers: [],
    },
    task: chain.task
      ? {
          id: chain.task.id,
          projectId: chain.task.projectId,
          assigneeId: chain.task.assigneeId,
          category: chain.task.category,
        }
      : null,
  });
}

/** `reviews.cancel` (§4.2): the version returns to the status it had when the request opened. */
export async function cancel(repo: ScopedRepository, input: CancelInput) {
  assertWritableFor(reviewRequestMachine, "cancel", input.workspaceStatus);
  return translated("Review request", () =>
    repo.transaction(async (tx) => {
      const chain = await lockReviewChain(tx, { requestId: input.requestId });
      const { request } = chain;
      if (!request) throw notFound("Review request");
      assertFresh("review_request", request, input.expectedRowVersion, requestRef);
      const domainActor = domainActorOf(input.actor, { ...chain, request });
      if (!domainActor) throw new AuthzDeniedError(deny("role"));
      const closure = await closeRequestUndecided(tx, { ...chain, request }, "cancel", domainActor, input.audit, input.reason);
      return {
        reviewRequest: await loadRequestView(tx, closure.request.id),
        version: versionRef(closure.version),
        task: closure.task,
      };
    }),
  );
}

export interface AmendInput {
  readonly requestId: string;
  readonly body: AmendReviewersInput;
  readonly actor: Actor;
  readonly workspaceStatus: WorkspaceStatus;
  readonly audit: AuditSource;
}

/** `reviews.amend` (§4.2): add seats, or remove pending ones; may close an ALL request. */
export async function amendReviewers(repo: ScopedRepository, input: AmendInput) {
  assertWritableFor(reviewRequestMachine, "amend_reviewers", input.workspaceStatus);
  const { body } = input;
  return translated("Review request", () =>
    repo.transaction(async (tx) => {
      // Lock order (§6.6): seat users and project first, then the deliverable chain.
      const [found] = await tx
        .select({ projectId: reviewRequests.projectId })
        .from(reviewRequests)
        .where(eq(reviewRequests.id, input.requestId))
        .limit(1);
      if (!found) throw new ReviewNotFoundError("review_request");
      const context = await lockSeatContext(tx, { projectId: found.projectId, userIds: userIdsOf(body.add ?? []) });
      const chain = await lockReviewChain(tx, { requestId: input.requestId });
      const { request, version, deliverable } = chain;
      const subject = subjectOf(chain);
      if (!request) throw notFound("Review request");
      assertProjectUnchanged(deliverable.projectId, found.projectId);
      assertFresh("review_request", request, body.expectedRowVersion, requestRef);
      const domainActor = domainActorOf(input.actor, { ...chain, request });
      if (!domainActor) throw new AuthzDeniedError(deny("role"));
      reviewRequestMachine.transition({ from: request.status, command: "amend_reviewers", actor: domainActor });

      const current = await tx
        .select()
        .from(reviewRequestReviewers)
        .where(eq(reviewRequestReviewers.requestId, request.id));

      const removeIds = new Set(body.remove ?? []);
      const removing = current.filter((seat) => removeIds.has(seat.id));
      if (removing.length !== removeIds.size) throw notFound("Reviewer seat");
      // Pending and ineligible seats can go; a seat with a decision is history (the decision row
      // points at it), even if the reviewer has since lost access.
      const withDecision =
        removing.length > 0
          ? await tx
              .select({ reviewerId: reviewDecisions.reviewerId })
              .from(reviewDecisions)
              .where(inArray(reviewDecisions.reviewerId, removing.map((seat) => seat.id)))
          : [];
      if (
        withDecision.length > 0 ||
        removing.some((seat) => seat.state === "approved" || seat.state === "changes_requested")
      ) {
        throw new ApiHttpError(409, "SEAT_DECIDED", "A reviewer who has decided cannot be removed.");
      }

      const remaining = current.filter((seat) => !removeIds.has(seat.id));
      const seated = new Set(
        remaining.map((seat) => (seat.userId ? `u:${seat.userId}` : `g:${seat.guestEmail}`)),
      );
      const added = await resolveSeats(tx, {
        stage: request.stage,
        projectId: deliverable.projectId,
        uploadedBy: subject.madeBy(chain),
        reviewers: body.add ?? [],
        context,
        alreadySeated: seated,
      });
      if (remaining.length + added.length === 0) {
        throw new ApiHttpError(422, "REVIEWER_NOT_ELIGIBLE", "A request needs at least one reviewer.");
      }
      if (remaining.length + added.length > REVIEWER_CAP) {
        throw new ApiHttpError(422, "REVIEWER_NOT_ELIGIBLE", `A request has at most ${REVIEWER_CAP} reviewers.`);
      }

      if (removing.length > 0) {
        await tx.delete(reviewRequestReviewers).where(inArray(reviewRequestReviewers.id, [...removeIds]));
      }
      const addedRows = seatRows(request.id, added);
      if (addedRows.length > 0) await tx.insert(reviewRequestReviewers).values(addedRows);

      const bumped = await tx.updateVersioned(reviewRequests, {
        id: request.id,
        expectedRowVersion: request.rowVersion,
        set: { updatedAt: new Date() },
      });
      await writeReviewAudit(tx, input.audit, {
        action: "review_request.reviewers_amended",
        targetType: "review_request",
        targetId: request.id,
        metadata: {
          added: added.map((seat) => seat.userId ?? seat.guestEmail),
          removed: removing.map((seat) => seat.userId ?? seat.guestEmail),
        },
      });
      await appendEvent(tx, {
        type: "review.reviewers_amended",
        aggregate: { id: bumped.id, seq: bumped.eventSeq },
        actor: eventActorOf(input.audit),
        payload: {
          ...subject.ref(bumped, chain),
          addedSeatIds: addedRows.map((seat) => seat.id),
          removedSeatIds: removing.map((seat) => seat.id),
        },
      });
      // Removing the last holdout can complete an ALL request.
      const { outcome } = await evaluateRequest(tx, bumped);
      const amendSource = { ...input.audit, cause: "reviewers_amended" };
      if (outcome.outcome !== "open") {
        await completeRequest(tx, { ...chain, request: bumped }, outcome.outcome, amendSource, "reviewers_amended");
      } else if (outcome.noEligibleReviewers) {
        await writeReviewAudit(tx, amendSource, {
          action: "review_request.no_eligible_reviewers",
          targetType: "review_request",
          targetId: request.id,
          metadata: {},
        });
        await appendEvent(tx, {
          type: "review.no_eligible_reviewers",
          aggregate: { id: bumped.id, seq: bumped.eventSeq },
          actor: eventActorOf(amendSource),
          payload: { ...subject.ref(bumped, chain), cause: "reviewers_amended" },
        });
      }
      const [versionNow] = await tx.select().from(versions).where(eq(versions.id, version.id)).limit(1);
      return {
        reviewRequest: await loadRequestView(tx, request.id),
        version: versionRef(versionNow!),
        task: await subject.task(tx, chain),
      };
    }),
  );
}

export type SeatCause = "role_changed" | "member_removed" | "assignment_removed" | "grant_removed";

/**
 * After any command that moves a user's access (§5.8): seats the user holds on
 * open requests that they can no longer decide become `ineligible` (one way,
 * Q4). The rule is evaluated again, so an ALL request waiting on that user can
 * close; with nobody left the request stays open and is audited for the PM.
 * Runs inside the caller's transaction, after its grant writes.
 */
export async function reconcile(
  tx: ScopedRepository,
  input: {
    readonly userIds: readonly string[];
    readonly cause: SeatCause;
    readonly audit: AuditSource;
    /** The users can no longer act at all (account deleted): no access check, every seat goes. */
    readonly gone?: boolean;
  },
): Promise<void> {
  if (input.userIds.length === 0) return;
  // Whoever has no live account holds nothing, whatever the caller said.
  const closedAccounts = new Set(
    (
      await tx
        .select({ id: users.id })
        .from(workspaceMembers)
        .innerJoin(users, eq(users.id, workspaceMembers.userId))
        .where(and(inArray(workspaceMembers.userId, [...input.userIds]), isNotNull(users.deletedAt)))
    ).map((row) => row.id),
  );
  // The join keeps requests about videos only; a script's join with its own container lock (W5).
  const heldBy = () =>
    tx
      .select({ requestId: reviewRequests.id, deliverableId: deliverables.id })
      .from(reviewRequestReviewers)
      .innerJoin(reviewRequests, eq(reviewRequests.id, reviewRequestReviewers.requestId))
      .innerJoin(deliverables, eq(deliverables.id, reviewRequests.deliverableId))
      .where(and(inArray(reviewRequestReviewers.userId, [...input.userIds]), eq(reviewRequests.status, "open")));

  // Every deliverable first, in ascending id order, before any request, version or
  // task: two deliverables of one task can then never wait on each other through
  // the task row (the order every other review command takes them in).
  const first = await heldBy();
  const deliverableIds = [...new Set(first.map((row) => row.deliverableId))].sort();
  if (deliverableIds.length === 0) return;
  await lockProjectsOf(tx, { deliverableIds });
  await tx
    .select({ id: deliverables.id })
    .from(deliverables)
    .where(inArray(deliverables.id, deliverableIds))
    .orderBy(deliverables.id)
    .for("update");
  // Re-read under the locks: requests may have closed or been superseded meanwhile.
  const locked = new Set(deliverableIds);
  const requests = [...new Map((await heldBy()).filter((row) => locked.has(row.deliverableId)).map((row) => [row.requestId, row])).values()].sort(
    (a, b) => (a.deliverableId + a.requestId).localeCompare(b.deliverableId + b.requestId),
  );

  for (const { requestId } of requests) {
    let chain;
    try {
      chain = await lockReviewChain(tx, { requestId });
    } catch (error) {
      if (error instanceof ReviewNotFoundError) continue; // deleted while we waited
      throw error;
    }
    const { request } = chain;
    if (!request || request.status !== "open") continue;
    const subject = subjectOf(chain);
    const seats = await tx
      .select()
      .from(reviewRequestReviewers)
      .where(
        and(
          eq(reviewRequestReviewers.requestId, request.id),
          inArray(reviewRequestReviewers.userId, [...input.userIds]),
        ),
      );
    const source = { ...input.audit, cause: input.cause };
    let changed = false;
    const projectClientId = await projectClientIdOf(tx, request.projectId);
    for (const seat of seats) {
      if (seat.state === "ineligible" || seat.userId === null) continue;
      const actor = input.gone || closedAccounts.has(seat.userId) ? null : await loadActor(tx, { userId: seat.userId });
      const eligible = seatEligible({
        actor,
        grantedProjectIds: actor ? (cachedGrants(actor)?.memberProjectIds ?? null) : null,
        stage: request.stage,
        projectId: request.projectId,
        projectClientId,
        uploadedBy: subject.madeBy(chain),
      });
      if (eligible) continue;
      await tx
        .update(reviewRequestReviewers)
        .set({ state: "ineligible", updatedAt: new Date() })
        .where(eq(reviewRequestReviewers.id, seat.id));
      await writeReviewAudit(tx, source, {
        action: "review_request.reviewer_ineligible",
        targetType: "review_request",
        targetId: request.id,
        metadata: { seatId: seat.id, userId: seat.userId, previousState: seat.state, cause: input.cause },
      });
      changed = true;
    }
    if (!changed) continue;

    const { outcome } = await evaluateRequest(tx, request);
    if (outcome.outcome === "open") {
      const bumped = await tx.updateVersioned(reviewRequests, {
        id: request.id,
        expectedRowVersion: request.rowVersion,
        set: { updatedAt: new Date() },
      });
      if (outcome.noEligibleReviewers) {
        await writeReviewAudit(tx, source, {
          action: "review_request.no_eligible_reviewers",
          targetType: "review_request",
          targetId: request.id,
          metadata: { cause: input.cause },
        });
        await appendEvent(tx, {
          type: "review.no_eligible_reviewers",
          aggregate: { id: bumped.id, seq: bumped.eventSeq },
          actor: eventActorOf(source),
          payload: { ...subject.ref(bumped, chain), cause: input.cause },
        });
      }
    } else {
      await completeRequest(tx, { ...chain, request }, outcome.outcome, source, "seat_ineligible");
    }
  }
}

export const reviews = { reviewerCandidates, requestReview, decide, cancel, amendReviewers, loadRequestView, loadOpenRequestView, loadDecisions };
/** After a project changes client: everyone seated on its open requests is judged again. */
export async function reconcileProject(
  tx: ScopedRepository,
  input: { readonly projectId: string; readonly audit: AuditSource },
): Promise<void> {
  const seated = await tx
    .select({ userId: reviewRequestReviewers.userId })
    .from(reviewRequestReviewers)
    .innerJoin(reviewRequests, eq(reviewRequests.id, reviewRequestReviewers.requestId))
    .where(and(eq(reviewRequests.projectId, input.projectId), eq(reviewRequests.status, "open")));
  const userIds = [...new Set(seated.flatMap((row) => row.userId ?? []))];
  await reconcile(tx, { userIds, cause: "grant_removed", audit: input.audit });
}

export const reviewSeats = { reconcile, reconcileProject };
