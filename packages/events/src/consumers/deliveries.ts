/**
 * Who an event notifies and with what (ARCHITECTURE §5 of the A8 plan, F10).
 * One function serves the Inbox and the email consumer, so the two cannot
 * disagree about recipients.
 *
 * Every recipient's access is re-checked here, when the consumer runs, not
 * when the event was written: a seat holder who lost access in between gets
 * nothing (`loadPolicyContext` + `authorize(view)`). The text is written for
 * the recipient's audience: a client never sees internal review states, and
 * people appear as a name only (D1).
 */
import { anonymousGuest, authorize, loadActor, loadPolicyContext, type ResourceRef } from "@repo/authz";
import {
  and,
  clientProjectAccess,
  deliverables,
  desc,
  eq,
  inArray,
  isNotNull,
  or,
  projectMemberAssignments,
  guestIdentities,
  projects,
  reviewDecisions,
  reviewRequestReviewers,
  reviewRequests,
  shareLinks,
  tasks,
  users,
  versions,
  workspaceMembers,
  workspaces,
  type ScopedRepository,
} from "@repo/db";
import type { NotificationType } from "@repo/shared";
import type { EventPayload } from "../catalogue.js";
import { isEvent, type ConsumerEvent } from "./envelope.js";

export type Audience = "staff" | "client";

export interface Delivery {
  readonly userId: string;
  readonly type: NotificationType;
  /** Also sent by email (subject to preferences). */
  readonly email: boolean;
  /** Null for an item about the workspace itself. */
  readonly projectId: string | null;
  /** Null for an item about a project rather than a version. */
  readonly versionId: string | null;
  readonly targetType: "review_request" | "version" | "project_access_request" | "workspace";
  readonly targetId: string;
  readonly groupKey: string;
  readonly text: (audience: Audience) => { title: string; body: string };
}

/** A delivery after the access check, with its text and link written for the recipient. */
export interface ResolvedDelivery extends Delivery {
  readonly audience: Audience;
  readonly title: string;
  readonly body: string;
  readonly linkUrl: string;
}

const linkFor = (audience: Audience, d: { projectId: string; versionId: string }) =>
  audience === "client"
    ? `/portal/videos/${encodeURIComponent(d.versionId)}`
    : `/projects/${encodeURIComponent(d.projectId)}/videos/${encodeURIComponent(d.versionId)}`;

interface ReviewFacts {
  readonly name: string;
  readonly versionNumber: number;
  readonly uploadedBy: string | null;
  readonly assigneeId: string | null;
  readonly requestedBy: string | null;
  readonly stage: "internal" | "client";
}

type ReviewRef = { requestId?: string; deliverableId: string; versionId: string; taskId: string | null };

async function loadFacts(repo: ScopedRepository, ref: ReviewRef): Promise<ReviewFacts | null> {
  const [row] = await repo
    .select({
      name: deliverables.name,
      versionNumber: versions.versionNumber,
      uploadedBy: versions.uploadedBy,
    })
    .from(versions)
    .innerJoin(deliverables, eq(deliverables.id, versions.deliverableId))
    .where(eq(versions.id, ref.versionId))
    .limit(1);
  if (!row) return null;
  let assigneeId: string | null = null;
  if (ref.taskId) {
    const [task] = await repo.select({ assigneeId: tasks.assigneeId }).from(tasks).where(eq(tasks.id, ref.taskId)).limit(1);
    assigneeId = task?.assigneeId ?? null;
  }
  let requestedBy: string | null = null;
  let stage: "internal" | "client" = "internal";
  if (ref.requestId) {
    const [request] = await repo
      .select({ requestedBy: reviewRequests.requestedBy, stage: reviewRequests.stage })
      .from(reviewRequests)
      .where(eq(reviewRequests.id, ref.requestId))
      .limit(1);
    requestedBy = request?.requestedBy ?? null;
    if (request?.stage === "client") stage = "client";
  }
  return {
    name: row.name,
    versionNumber: row.versionNumber,
    uploadedBy: row.uploadedBy,
    assigneeId,
    requestedBy,
    stage,
  };
}

async function userName(repo: ScopedRepository, userId: string | null): Promise<string> {
  if (!userId) return "Someone";
  const [row] = await repo
    .select({ name: users.name })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(eq(workspaceMembers.userId, userId))
    .limit(1);
  return row?.name ?? "Someone";
}

/** The name a guest gave when they decided, which only staff read. */
async function guestName(repo: ScopedRepository, decisionId: string): Promise<string> {
  const [row] = await repo.select({ name: reviewDecisions.guestName }).from(reviewDecisions).where(eq(reviewDecisions.id, decisionId)).limit(1);
  return row?.name ?? "A guest";
}

/** Every owner, and the project managers assigned to the project. */
async function ownersAndPms(repo: ScopedRepository, projectId: string): Promise<string[]> {
  const rows = await repo
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .leftJoin(
      projectMemberAssignments,
      and(eq(projectMemberAssignments.memberId, workspaceMembers.id), eq(projectMemberAssignments.projectId, projectId)),
    )
    .where(
      or(
        eq(workspaceMembers.role, "agency_owner"),
        and(eq(workspaceMembers.role, "project_manager"), isNotNull(projectMemberAssignments.id)),
      ),
    );
  return rows.map((row) => row.userId);
}

/**
 * "The PM" of a PM item (A8 plan Q4): the requester if they are an owner or PM;
 * otherwise the project managers assigned to the project; otherwise every owner.
 */
export async function pmRecipients(
  repo: ScopedRepository,
  input: { projectId: string; requestedBy: string | null },
): Promise<string[]> {
  const managers = await repo
    .select({ id: workspaceMembers.id, userId: workspaceMembers.userId, role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(inArray(workspaceMembers.role, ["agency_owner", "project_manager"]));
  if (input.requestedBy && managers.some((m) => m.userId === input.requestedBy)) return [input.requestedBy];
  const assigned = await repo
    .select({ memberId: projectMemberAssignments.memberId })
    .from(projectMemberAssignments)
    .where(eq(projectMemberAssignments.projectId, input.projectId));
  const assignedIds = new Set(assigned.map((a) => a.memberId));
  const assignedPms = managers.filter((m) => m.role === "project_manager" && assignedIds.has(m.id));
  if (assignedPms.length > 0) return assignedPms.map((m) => m.userId);
  return managers.filter((m) => m.role === "agency_owner").map((m) => m.userId);
}

async function seatUsers(repo: ScopedRepository, requestId: string, filter: { seatIds?: readonly string[]; pending?: boolean }) {
  const rows = await repo
    .select({ id: reviewRequestReviewers.id, userId: reviewRequestReviewers.userId, state: reviewRequestReviewers.state })
    .from(reviewRequestReviewers)
    .where(eq(reviewRequestReviewers.requestId, requestId));
  return rows.filter(
    (seat) =>
      seat.userId !== null &&
      (!filter.seatIds || filter.seatIds.includes(seat.id)) &&
      (!filter.pending || seat.state === "pending"),
  ) as { id: string; userId: string; state: string }[];
}

const unique = <T>(values: readonly (T | null | undefined)[]): T[] => [...new Set(values.filter((v): v is T => v != null))];

type Intent = Pick<Delivery, "userId" | "type" | "email" | "text"> & {
  /** Someone has to act on it, so it also goes to the person whose act raised it. */
  readonly alsoToActor?: boolean;
};

const finalFiles = (name: string) => ({ title: `Final files ready: ${name}`, body: `The final files of ${name} are ready.` });

/** The version that was handed over, while it still is: reopening takes it back. */
async function deliveredVersion(repo: ScopedRepository, deliverableId: string): Promise<string | null> {
  const [row] = await repo
    .select({ versionId: deliverables.currentVersionId })
    .from(deliverables)
    .where(and(eq(deliverables.id, deliverableId), isNotNull(deliverables.deliveredAt)))
    .limit(1);
  return row?.versionId ?? null;
}

/** The deliveries an event intends, before the access check and the actor exclusion. */
async function intents(repo: ScopedRepository, event: ConsumerEvent): Promise<{
  readonly list: Intent[];
  readonly resource: ResourceRef;
  readonly refs: Pick<Delivery, "targetType" | "targetId" | "groupKey"> & { readonly projectId: string; readonly versionId: string };
} | null> {
  if (isEvent(event, "version.ready") || isEvent(event, "version.failed")) {
    const p = event.payload;
    const facts = await loadFacts(repo, p);
    if (!facts) return null;
    const ready = event.type === "version.ready";
    return {
      resource: { kind: "version", id: p.versionId },
      refs: { projectId: p.projectId, versionId: p.versionId, targetType: "version", targetId: p.versionId, groupKey: `version:${p.versionId}` },
      list: [
        {
          userId: p.uploadedBy,
          type: ready ? "version_ready" : "version_failed",
          email: false,
          text: () =>
            ready
              ? { title: `Version ${p.versionNumber} is ready`, body: `${facts.name} finished processing and can be reviewed.` }
              : { title: `Version ${p.versionNumber} failed to process`, body: `${facts.name} could not be processed. Upload it again.` },
        },
      ],
    };
  }

  if (isEvent(event, "deliverable.delivered")) {
    const { projectId, deliverableId } = event.payload;
    const versionId = await deliveredVersion(repo, deliverableId);
    const facts = versionId && (await loadFacts(repo, { deliverableId, versionId, taskId: null }));
    if (!facts) return null;
    const contacts = await repo
      .select({ userId: workspaceMembers.userId })
      .from(clientProjectAccess)
      .innerJoin(workspaceMembers, eq(workspaceMembers.id, clientProjectAccess.memberId))
      .where(eq(clientProjectAccess.projectId, projectId));
    return {
      resource: { kind: "version", id: versionId },
      refs: { projectId, versionId, targetType: "version", targetId: versionId, groupKey: `version:${versionId}` },
      list: contacts.map(({ userId }) => ({ userId, type: "delivered", email: true, text: () => finalFiles(facts.name) })),
    };
  }

  if (
    !(
      isEvent(event, "review.requested") ||
      isEvent(event, "review.decided") ||
      isEvent(event, "review.completed") ||
      isEvent(event, "review.cancelled") ||
      isEvent(event, "review.superseded") ||
      isEvent(event, "review.reviewers_amended") ||
      isEvent(event, "review.no_eligible_reviewers")
    )
  ) {
    return null;
  }
  const p = event.payload as EventPayload<"review.requested"> & Record<string, unknown>;
  const facts = await loadFacts(repo, p);
  if (!facts) return null;
  const refs = {
    projectId: p.projectId,
    versionId: p.versionId,
    targetType: "review_request" as const,
    targetId: p.requestId,
    groupKey: `review:${p.requestId}`,
  };
  const resource: ResourceRef = { kind: "review_request", id: p.requestId };
  const label = `${facts.name} v${facts.versionNumber}`;
  const list: Intent[] = [];

  switch (event.type) {
    case "review.requested":
    case "review.reviewers_amended": {
      const requester = await userName(repo, facts.requestedBy);
      const seatIds = event.type === "review.requested" ? p.seatIds : (event.payload as EventPayload<"review.reviewers_amended">).addedSeatIds;
      for (const seat of await seatUsers(repo, p.requestId, { seatIds })) {
        list.push({
          userId: seat.userId,
          type: "review_requested",
          email: true,
          text: () => ({ title: `Review requested: ${facts.name}`, body: `${requester} asked you to review ${label}.` }),
        });
      }
      break;
    }
    case "review.decided": {
      const d = event.payload as EventPayload<"review.decided">;
      if (d.outcome !== "open") break; // a closing decision is announced by review.completed
      if (!facts.requestedBy) break;
      const seats = await repo
        .select({ state: reviewRequestReviewers.state })
        .from(reviewRequestReviewers)
        .where(eq(reviewRequestReviewers.requestId, p.requestId));
      const counted = seats.filter((s) => s.state !== "ineligible");
      const approved = counted.filter((s) => s.state === "approved").length;
      const decider = d.decidedBy.kind === "guest" ? await guestName(repo, d.decisionId) : await userName(repo, d.decidedBy.id);
      list.push({
        userId: facts.requestedBy,
        type: "review_decided",
        email: false,
        text: () => ({
          title: `${decider} ${d.decision === "approve" ? "approved" : "responded to"} ${facts.name}`,
          body: `${approved} of ${counted.length} approved ${label}.`,
        }),
      });
      break;
    }
    case "review.completed": {
      const c = event.payload as EventPayload<"review.completed">;
      const type: NotificationType = c.outcome === "approved" ? "review_decided" : "changes_requested";
      const text = () =>
        c.outcome === "approved"
          ? { title: `${facts.name} approved`, body: `${label} was approved.` }
          : { title: `Changes requested on ${facts.name}`, body: `Changes were requested on ${label}.` };
      for (const userId of unique([facts.uploadedBy, facts.assigneeId, facts.requestedBy])) {
        list.push({ userId, type, email: true, text });
      }
      if (c.outcome === "approved" && c.stage === "internal" && !c.isFinal) {
        const requester = await pmRecipients(repo, { projectId: p.projectId, requestedBy: facts.requestedBy });
        for (const userId of unique([...requester, ...(await ownersAndPms(repo, p.projectId))])) {
          list.push({
            userId,
            type: "send_to_client_ready",
            email: false,
            alsoToActor: true,
            text: () => ({ title: `Ready to send to the client: ${facts.name}`, body: `${label} passed internal review.` }),
          });
        }
      }
      if (c.outcome === "approved" && c.isFinal && (c.earning?.status === "no_payee" || c.earning?.status === "no_rate")) {
        const reason = c.earning.status;
        for (const userId of await pmRecipients(repo, { projectId: p.projectId, requestedBy: facts.requestedBy })) {
          list.push({
            userId,
            type: "payable_editor_missing",
            email: false,
            text: () => ({
              title: `No earning accrued for ${facts.name}`,
              body:
                reason === "no_payee"
                  ? `${label} was approved but has no payable editor. Set one to accrue the earning.`
                  : `${label} was approved but its payee has no per-deliverable rate. Record the earning as an adjustment.`,
            }),
          });
        }
      }
      break;
    }
    case "review.cancelled":
    case "review.superseded": {
      const cancelled = event.type === "review.cancelled";
      for (const seat of await seatUsers(repo, p.requestId, { pending: true })) {
        list.push({
          userId: seat.userId,
          type: "review_closed",
          email: false,
          text: () => ({
            title: `Review closed: ${facts.name}`,
            body: cancelled ? `The review of ${label} was cancelled.` : `${label} was replaced by a newer version.`,
          }),
        });
      }
      break;
    }
    case "review.no_eligible_reviewers": {
      for (const userId of await pmRecipients(repo, { projectId: p.projectId, requestedBy: facts.requestedBy })) {
        list.push({
          userId,
          type: "no_eligible_reviewers",
          email: false,
          text: () => ({ title: `No reviewers left on ${facts.name}`, body: `Nobody who can decide ${label} is left. Add a reviewer or cancel the request.` }),
        });
      }
      break;
    }
  }
  return { list, resource, refs };
}

type AccessEvent = ConsumerEvent<"project.access_requested"> | ConsumerEvent<"project.access_decided">;

/**
 * Project access (B2c). The request goes to the project's PMs, else the owners.
 * The answer goes back to the editor, who after a refusal may not see the
 * project, so that one is checked by role alone and names nothing.
 */
async function accessDeliveries(repo: ScopedRepository, event: AccessEvent): Promise<ResolvedDelivery[]> {
  const { requestId, projectId, userId } = event.payload;
  const [project] = await repo.select({ name: projects.name }).from(projects).where(eq(projects.id, projectId)).limit(1);
  if (!project) return [];
  const base = {
    email: false,
    projectId,
    versionId: null,
    targetType: "project_access_request" as const,
    targetId: requestId,
    groupKey: `access:${requestId}`,
    audience: "staff" as const,
  };
  const delivery = (to: string, type: NotificationType, text: { title: string; body: string }, linkUrl: string) => ({
    ...base,
    userId: to,
    type,
    ...text,
    text: () => text,
    linkUrl,
  });

  if (isEvent(event, "project.access_requested")) {
    const requester = await userName(repo, userId);
    const out: ResolvedDelivery[] = [];
    for (const to of await pmRecipients(repo, { projectId, requestedBy: null })) {
      if (!(await audienceOf(repo, to, { kind: "project", id: projectId }))) continue;
      const text = { title: `Access requested: ${project.name}`, body: `${requester} asked to be added to this project.` };
      out.push(delivery(to, "project_access_requested", text, "/projects"));
    }
    return out;
  }

  const actor = await loadActor(repo, { userId });
  if (!actor || actor.kind !== "member") return [];
  if (event.payload.decision === "decline") {
    const text = { title: "Access request declined", body: "Ask your project manager if you still need it." };
    return [delivery(userId, "project_access_decided", text, "/projects")];
  }
  if (!(await audienceOf(repo, userId, { kind: "project", id: projectId }))) return [];
  const text = { title: `Access granted: ${project.name}`, body: "You can open the project now." };
  return [delivery(userId, "project_access_decided", text, `/projects/${encodeURIComponent(projectId)}`)];
}

const STORAGE_TEXT = {
  warning_80: () => ({ title: "Storage usage is high", body: "The workspace has used 80% of its included storage." }),
  limit_100: () => ({
    title: "Storage limit reached",
    body: "The workspace has used all of its included storage. Add storage to keep uploading.",
  }),
  blocked_110: (overage: boolean) => ({
    title: "Storage is full",
    body: overage
      ? "The workspace is past its storage limit. Uploads continue as paid overage."
      : "Uploads are blocked until you add storage or free some space.",
  }),
} as const;

/** Storage alerts (B7-PLAN §5.5): the owners, as long as they may still read billing. */
async function storageDeliveries(
  repo: ScopedRepository,
  event: ConsumerEvent<"workspace.storage_level_raised">,
): Promise<ResolvedDelivery[]> {
  const [workspace] = await repo.select({ planConfig: workspaces.planConfig }).from(workspaces).limit(1);
  if (!workspace) return [];
  const text = STORAGE_TEXT[event.payload.level](workspace.planConfig.overageEnabled);
  const resource: ResourceRef = { kind: "workspace", id: repo.workspaceId };
  const owners = await repo
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.role, "agency_owner"));
  const out: ResolvedDelivery[] = [];
  for (const { userId } of owners) {
    const actor = await loadActor(repo, { userId });
    if (!actor || !authorize(await loadPolicyContext(repo, actor), resource, "view_billing").allow) continue;
    out.push({
      userId,
      type: "storage_alert",
      email: true,
      projectId: null,
      versionId: null,
      targetType: "workspace",
      targetId: repo.workspaceId,
      groupKey: `storage:${repo.workspaceId}`,
      audience: "staff",
      ...text,
      text: () => text,
      linkUrl: "/billing",
    });
  }
  return out;
}

function refsFor(resource: ResourceRef) {
  if (resource.kind === "project") return { projectIds: [resource.id] };
  return resource.kind === "version" ? { versionIds: [resource.id] } : { requestIds: [resource.id] };
}

/** Who may see the target now, and as what; null when they may not. */
async function audienceOf(repo: ScopedRepository, userId: string, resource: ResourceRef): Promise<Audience | null> {
  const actor = await loadActor(repo, { userId });
  if (!actor || (actor.kind !== "member" && actor.kind !== "client")) return null;
  const ctx = await loadPolicyContext(repo, actor, refsFor(resource));
  if (!authorize(ctx, resource, "view").allow) return null;
  return actor.kind === "client" ? "client" : "staff";
}

/**
 * The event's deliveries, minus the actor, minus anyone who can no longer see
 * the target, one per recipient and type, with text and link for their audience.
 */
export async function resolveDeliveries(repo: ScopedRepository, event: ConsumerEvent): Promise<ResolvedDelivery[]> {
  if (isEvent(event, "project.access_requested") || isEvent(event, "project.access_decided")) {
    return accessDeliveries(repo, event);
  }
  if (isEvent(event, "workspace.storage_level_raised")) return storageDeliveries(repo, event);
  const planned = await intents(repo, event);
  if (!planned) return [];
  const actorUserId = event.actor && (event.actor.kind === "member" || event.actor.kind === "client") ? event.actor.id : null;
  const audiences = new Map<string, Audience | null>();
  const seen = new Set<string>();
  const out: ResolvedDelivery[] = [];
  for (const intent of planned.list) {
    if (intent.userId === actorUserId && !intent.alsoToActor) continue;
    const key = `${intent.userId}:${intent.type}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!audiences.has(intent.userId)) audiences.set(intent.userId, await audienceOf(repo, intent.userId, planned.resource));
    const audience = audiences.get(intent.userId);
    if (!audience) continue;
    const { userId, type, email, text } = intent;
    const delivery: Delivery = { userId, type, email, text, ...planned.refs };
    out.push({ ...delivery, audience, ...intent.text(audience), linkUrl: linkFor(audience, planned.refs) });
  }
  return out;
}

/** A mail to someone without an account, about the share link they were given. */
export interface GuestMail {
  readonly email: string;
  readonly type: NotificationType;
  readonly shareLinkId: string;
  readonly tokenKeyId: string;
  readonly hasPasscode: boolean;
  readonly title: string;
  readonly body: string;
  /** They asked to get no more mails about this link. */
  readonly stopped: boolean;
}

/**
 * The guests an event writes to (B6-PLAN §6). As with members, what it is about is
 * read again now: a closed review, a seat taken back or a link that no longer
 * opens gives nothing.
 */
export async function resolveGuestMails(repo: ScopedRepository, event: ConsumerEvent): Promise<GuestMail[]> {
  if (isEvent(event, "deliverable.delivered")) return deliveredGuestMails(repo, event.payload.deliverableId);
  if (!isEvent(event, "delivery.sent_to_client")) return [];
  const { requestId, shareLinkId, guestSeatIds, deliverableId, versionId } = event.payload;
  if (shareLinkId === null || guestSeatIds.length === 0) return [];
  const [link] = await repo.select().from(shareLinks).where(eq(shareLinks.id, shareLinkId)).limit(1);
  const opens = link && link.status === "active" && link.revokedAt === null && (link.expiresAt === null || link.expiresAt > new Date());
  if (!opens || link.tokenKeyId === null) return [];
  const { tokenKeyId } = link;
  // The link of a suspended workspace opens nothing, and nothing is asked of an archived video.
  const [place] = await repo
    .select({ status: workspaces.status, isArchived: deliverables.isArchived })
    .from(deliverables)
    .innerJoin(workspaces, eq(workspaces.id, deliverables.workspaceId))
    .where(eq(deliverables.id, deliverableId))
    .limit(1);
  if (!place || place.status === "suspended" || place.isArchived) return [];
  const facts = await loadFacts(repo, { requestId, deliverableId, versionId, taskId: null });
  if (!facts) return [];
  const seats = await repo
    .select({ email: reviewRequestReviewers.guestEmail, stoppedAt: guestIdentities.emailsStoppedAt })
    .from(reviewRequestReviewers)
    .innerJoin(reviewRequests, eq(reviewRequests.id, reviewRequestReviewers.requestId))
    .leftJoin(guestIdentities, and(eq(guestIdentities.shareLinkId, shareLinkId), eq(guestIdentities.email, reviewRequestReviewers.guestEmail)))
    .where(
      and(
        inArray(reviewRequestReviewers.id, [...guestSeatIds]),
        eq(reviewRequestReviewers.state, "pending"),
        isNotNull(reviewRequestReviewers.guestEmail),
        eq(reviewRequests.status, "open"),
      ),
    )
    .orderBy(reviewRequestReviewers.id);
  const sender = await userName(repo, facts.requestedBy);
  return seats.map((seat) => ({
    email: seat.email!,
    type: "review_requested",
    shareLinkId,
    tokenKeyId,
    hasPasscode: link.passcodeHash !== null,
    title: `Review requested: ${facts.name}`,
    body: `${sender} asked you to review ${facts.name} v${facts.versionNumber}.`,
    stopped: seat.stoppedAt !== null,
  }));
}

/**
 * Whoever decided on the video as a guest hears once that it was delivered, by the
 * newest of their links that still shows it. Stopping the mails of that link does
 * not send them by an older one.
 */
async function deliveredGuestMails(repo: ScopedRepository, deliverableId: string): Promise<GuestMail[]> {
  const versionId = await deliveredVersion(repo, deliverableId);
  const facts = versionId && (await loadFacts(repo, { deliverableId, versionId, taskId: null }));
  if (!facts) return [];
  const deciders = await repo
    .select({
      email: guestIdentities.email,
      stoppedAt: guestIdentities.emailsStoppedAt,
      shareLinkId: shareLinks.id,
      tokenKeyId: shareLinks.tokenKeyId,
      passcodeHash: shareLinks.passcodeHash,
    })
    .from(reviewDecisions)
    .innerJoin(reviewRequests, eq(reviewRequests.id, reviewDecisions.requestId))
    .innerJoin(guestIdentities, eq(guestIdentities.id, reviewDecisions.decidedById))
    .innerJoin(shareLinks, eq(shareLinks.id, guestIdentities.shareLinkId))
    .where(and(eq(reviewRequests.deliverableId, deliverableId), eq(reviewDecisions.decidedByKind, "guest"), isNotNull(shareLinks.tokenKeyId)))
    .orderBy(desc(reviewDecisions.createdAt), desc(reviewDecisions.id));
  const shows = new Map<string, boolean>();
  const mails = new Map<string, GuestMail>();
  for (const { email, stoppedAt, shareLinkId, tokenKeyId, passcodeHash } of deciders) {
    if (mails.has(email)) continue;
    if (!shows.has(shareLinkId)) {
      const ctx = await loadPolicyContext(repo, anonymousGuest(repo, shareLinkId), { versionIds: [versionId] });
      shows.set(shareLinkId, authorize(ctx, { kind: "version", id: versionId }, "view").allow);
    }
    if (!shows.get(shareLinkId)) continue;
    const mail = { email, type: "delivered", shareLinkId, tokenKeyId: tokenKeyId!, hasPasscode: passcodeHash !== null, stopped: stoppedAt !== null } as const;
    mails.set(email, { ...mail, ...finalFiles(facts.name) });
  }
  return [...mails.values()];
}
