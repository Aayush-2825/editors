/**
 * `versions.sendToClient` (B6-PLAN §5.1): in one transaction the version becomes
 * visible to the client, their review opens, and guests get a link. The review is
 * `requestReview`'s own work, so seats, states and errors are the same.
 *
 * Locks (MASTER §5): seat holders → project → the link to reuse, FOR UPDATE →
 * deliverable → request → version → task. A new link is inserted last, on rows
 * already held.
 */
import type { Actor } from "@repo/authz";
import { appendEvent, eventActorOf, writeReviewAudit, type ShareTokens } from "@repo/commands";
import {
  and,
  desc,
  eq,
  gt,
  isNotNull,
  isNull,
  or,
  reviewRequestReviewers,
  shareLinks,
  type ScopedRepository,
} from "@repo/db";
import type { SendToClientInput, WorkspaceStatus } from "@repo/shared";
import { ApiHttpError } from "../lib/errors.js";
import type { StoredPasscode } from "../lib/passcode.js";
import { requestReview } from "./reviews.js";
import { insertLink } from "./share-links.js";
import type { AuditSource } from "./support.js";

export interface SendToClient {
  readonly versionId: string;
  readonly body: SendToClientInput;
  readonly passcode: StoredPasscode | null;
  readonly tokens: ShareTokens;
  readonly actor: Actor;
  readonly workspaceStatus: WorkspaceStatus;
  readonly audit: AuditSource & { readonly actorUserId: string | null };
  readonly complete: (tx: ScopedRepository, body: object) => Promise<void>;
}

/**
 * The newest link that is what this send would make: this video, open, the same
 * rights and the same end. One with a passcode is never reused, because the sender
 * asked for none, or for one nobody can compare it with.
 */
async function reusableLink(tx: ScopedRepository, deliverableId: string, input: SendToClient) {
  if (input.passcode) return null;
  const { canComment, canDownload, expiresAt } = input.body.link;
  const [link] = await tx
    .select({ id: shareLinks.id, tokenKeyId: shareLinks.tokenKeyId })
    .from(shareLinks)
    .where(
      and(
        eq(shareLinks.scopeType, "deliverable"),
        eq(shareLinks.deliverableId, deliverableId),
        eq(shareLinks.mode, "review"),
        eq(shareLinks.status, "active"),
        isNull(shareLinks.revokedAt),
        or(isNull(shareLinks.expiresAt), gt(shareLinks.expiresAt, new Date())),
        expiresAt ? eq(shareLinks.expiresAt, new Date(expiresAt)) : isNull(shareLinks.expiresAt),
        eq(shareLinks.canApprove, true),
        eq(shareLinks.canComment, canComment),
        eq(shareLinks.canDownload, canDownload),
        isNull(shareLinks.passcodeHash),
        isNotNull(shareLinks.tokenKeyId),
      ),
    )
    .orderBy(desc(shareLinks.createdAt), desc(shareLinks.id))
    .limit(1)
    .for("update");
  return link && input.tokens.token(link.id, link.tokenKeyId!) !== null ? { id: link.id, tokenKeyId: link.tokenKeyId! } : null;
}

export async function sendToClient(repo: ScopedRepository, input: SendToClient) {
  const { body, audit } = input;
  const reviewers = [...body.clientUserIds.map((userId) => ({ userId })), ...body.guestEmails.map((guestEmail) => ({ guestEmail }))];
  const forGuests = body.guestEmails.length > 0;
  // Here and not in the schema: a retry of a send that went through is answered as before.
  if (body.link.expiresAt && Date.parse(body.link.expiresAt) <= Date.now()) {
    throw new ApiHttpError(400, "VALIDATION_ERROR", "Choose a time to come for the link to end.");
  }

  return requestReview(
    repo,
    {
      versionId: input.versionId,
      body: {
        stage: "client",
        reviewers,
        message: body.message,
        dueAt: body.dueAt,
        expectedRowVersion: body.expectedRowVersion,
        makeClientVisible: true,
      },
      actor: input.actor,
      workspaceStatus: input.workspaceStatus,
      audit,
      complete: input.complete,
    },
    {
      before: async (tx, { deliverableId }) => (forGuests ? reusableLink(tx, deliverableId, input) : null),
      // Before the copy is judged: a second send is told that the first went, not that its page is old.
      check: ({ request, deliverable }, project) => {
        if (request) throw new ApiHttpError(409, "REQUEST_ALREADY_OPEN", "This version already has an open review.");
        if (deliverable.isArchived) throw new ApiHttpError(409, "DELIVERABLE_ARCHIVED", "This video asset is archived.");
        if (project.archived) throw new ApiHttpError(409, "INVALID_TRANSITION", "This project is archived.");
      },
      after: async (tx, { chain: { version, deliverable }, requestId, held }) => {
        let shareLink: { id: string; reused: boolean; tokenKeyId: string } | null = null;
        if (held) shareLink = { id: held.id, reused: true, tokenKeyId: held.tokenKeyId };
        else if (forGuests) {
          const { link } = await insertLink(tx, {
            tokens: input.tokens,
            values: {
              scopeType: "deliverable",
              mode: "review",
              deliverableId: deliverable.id,
              projectId: deliverable.projectId,
              ...(input.passcode ?? {}),
              expiresAt: body.link.expiresAt ? new Date(body.link.expiresAt) : null,
              canComment: body.link.canComment,
              canApprove: true,
              canDownload: body.link.canDownload,
              createdById: audit.actorUserId,
            },
            requested: { scope: "video", mode: "review", assetId: deliverable.id },
            audit,
          });
          shareLink = { id: link.id, reused: false, tokenKeyId: link.tokenKeyId! };
        }

        const seats = await tx
          .select({ id: reviewRequestReviewers.id, guestEmail: reviewRequestReviewers.guestEmail })
          .from(reviewRequestReviewers)
          .where(eq(reviewRequestReviewers.requestId, requestId))
          .orderBy(reviewRequestReviewers.id);
        const guestSeatIds = seats.filter((seat) => seat.guestEmail !== null).map((seat) => seat.id);
        await writeReviewAudit(tx, audit, {
          action: "version.sent_to_client",
          targetType: "version",
          targetId: version.id,
          metadata: {
            requestId,
            clients: seats.length - guestSeatIds.length,
            guests: guestSeatIds.length,
            shareLinkId: shareLink?.id ?? null,
            linkReused: shareLink?.reused ?? false,
          },
        });
        await appendEvent(tx, {
          type: "delivery.sent_to_client",
          aggregate: { id: requestId, seq: 0 },
          actor: eventActorOf(audit),
          payload: {
            requestId,
            versionId: version.id,
            deliverableId: deliverable.id,
            projectId: deliverable.projectId,
            shareLinkId: shareLink?.id ?? null,
            guestSeatIds,
          },
        });
        return { shareLink };
      },
    },
  );
}

/** As it is stored under the Idempotency-Key: the link by its key, never its address. */
export type SentToClient = Awaited<ReturnType<typeof sendToClient>>;
