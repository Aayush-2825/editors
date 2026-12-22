import { createHash } from "node:crypto";
import { appendEvent, eventActorOf, type ShareTokens } from "@repo/commands";
import {
  and,
  auditLogs,
  deliverables,
  eq,
  generateId,
  guestSessions,
  hasClientVisibleVersion,
  inArray,
  isNull,
  or,
  shareLinks as shareLinksTable,
  type ScopedRepository,
} from "@repo/db";
import { shareLinkMachine, type Actor, type ShareLinkStatus } from "@repo/domain";
import type { WorkspaceStatus } from "@repo/shared";
import { ApiHttpError } from "../lib/errors.js";
import { shareScopeWire } from "../lib/media-wire.js";
import { lockProjectsOf } from "./project-locks.js";
import { assertFresh, assertWritableFor, versioned, type AuditSource } from "./support.js";

type ShareLinkRow = typeof shareLinksTable.$inferSelect;

export const hashShareToken = (token: string): string => createHash("sha256").update(token).digest("hex");

/** What a staff caller may see of a link: never the token or passcode hash. */
export function toShareLinkView(row: ShareLinkRow) {
  return {
    id: row.id,
    scope: shareScopeWire(row.scopeType),
    mode: row.mode,
    assetId: row.deliverableId,
    projectId: row.projectId,
    folderName: row.folderName,
    canComment: row.canComment,
    canApprove: row.canApprove,
    canDownload: row.canDownload,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    status: shareLinkStatus(row),
    rowVersion: row.rowVersion,
    createdAt: row.createdAt,
  };
}

/** Revoked is stored; expired is derived from `expires_at`. */
export function shareLinkStatus(
  row: Pick<ShareLinkRow, "status" | "revokedAt" | "expiresAt">,
  now = new Date(),
): ShareLinkStatus {
  if (row.status === "revoked" || row.revokedAt) return "revoked";
  if (row.expiresAt && row.expiresAt.getTime() <= now.getTime()) return "expired";
  return "active";
}

/** What anyone outside gets for a link that is no longer open: 404 when revoked, 410 when expired. */
export function assertLinkOpen(link: Pick<ShareLinkRow, "status" | "revokedAt" | "expiresAt"> | undefined): void {
  const status = link ? shareLinkStatus(link) : "revoked";
  if (status === "revoked") {
    throw new ApiHttpError(404, "SHARE_LINK_NOT_FOUND", "Share link is invalid or has been revoked.");
  }
  if (status === "expired") throw new ApiHttpError(410, "SHARE_LINK_EXPIRED", "This share link has expired.");
}

export interface RevokeShareLinkInput {
  readonly shareLinkId: string;
  readonly expectedRowVersion: number;
  readonly actor: Actor;
  readonly workspaceStatus: WorkspaceStatus;
  readonly audit: AuditSource;
}

const notFound = () => new ApiHttpError(404, "SHARE_LINK_NOT_FOUND", "Share link not found.");

/** What the link was to show was deleted since the caller was let in. */
const scopeGone = () => new ApiHttpError(404, "NOT_FOUND", "What you wanted to share was not found.");

/**
 * The links a delete takes with it, locked before the work they show: a guest's
 * decision holds its link first and the deliverable after (MASTER §5).
 */
export async function lockLinksOf(tx: ScopedRepository, of: { deliverableId: string } | { projectId: string }): Promise<void> {
  await tx
    .select({ id: shareLinksTable.id })
    .from(shareLinksTable)
    .where(
      "projectId" in of
        ? // A link to one video need not name its project.
          or(
            eq(shareLinksTable.projectId, of.projectId),
            inArray(shareLinksTable.deliverableId, tx.select({ id: deliverables.id }).from(deliverables).where(eq(deliverables.projectId, of.projectId))),
          )
        : eq(shareLinksTable.deliverableId, of.deliverableId),
    )
    .orderBy(shareLinksTable.id)
    .for("update");
}

/**
 * `shareLinks.revoke` (§4.4). Ends every guest session of the link in the same
 * step; an open review request stays open. Locks: `share_links` FOR UPDATE, then
 * its `guest_sessions` in id order, so a decision under way finishes first. On the §5.7 allowlist, so it also runs in a
 * `read_only` workspace. Audited in the same transaction.
 */
export async function revoke(
  repo: ScopedRepository,
  input: RevokeShareLinkInput,
): Promise<ReturnType<typeof toShareLinkView>> {
  assertWritableFor(shareLinkMachine, "revoke", input.workspaceStatus);

  return repo.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(shareLinksTable)
      .where(eq(shareLinksTable.id, input.shareLinkId))
      .limit(1)
      .for("update");
    if (!existing) throw notFound();
    assertFresh("share_link", existing, input.expectedRowVersion, toShareLinkView);

    const result = shareLinkMachine.transition({
      from: shareLinkStatus(existing),
      command: "revoke",
      actor: input.actor,
    });

    const revokedAt = new Date();
    const updated = await versioned("share_link", toShareLinkView, notFound, () =>
      tx.updateVersioned(shareLinksTable, {
        id: existing.id,
        expectedRowVersion: input.expectedRowVersion,
        set: { status: "revoked", revokedAt },
      }),
    );
    const live = await tx
      .select({ id: guestSessions.id })
      .from(guestSessions)
      .where(and(eq(guestSessions.shareLinkId, existing.id), isNull(guestSessions.revokedAt)))
      .orderBy(guestSessions.id)
      .for("update");
    await tx.update(guestSessions).set({ revokedAt }).where(inArray(guestSessions.id, live.map((row) => row.id)));

    await tx.insert(auditLogs).values({
      id: generateId(),
      actorUserId: input.audit.actorUserId,
      action: "share_link.revoked",
      targetType: "share_link",
      targetId: existing.id,
      ipAddress: input.audit.ipAddress ?? null,
      userAgent: input.audit.userAgent ?? null,
      metadata: { command: result.command, scope: existing.scopeType, mode: existing.mode },
    });
    await appendEvent(tx, {
      type: "share_link.revoked",
      aggregate: { id: updated.id, seq: updated.eventSeq },
      actor: eventActorOf(input.audit),
      payload: { shareLinkId: updated.id, projectId: updated.projectId },
    });

    return toShareLinkView(updated);
  });
}

export interface CreateShareLinkInput {
  readonly values: Omit<typeof shareLinksTable.$inferInsert, "id" | "workspaceId" | "tokenHash" | "tokenKeyId">;
  readonly tokens: ShareTokens;
  /** Written to the audit row: what the caller asked for. */
  readonly requested: { readonly scope: string; readonly mode: string; readonly assetId: string | null };
  readonly audit: AuditSource;
}

/** The link with its audit row and event. The caller holds the project, and the video if it names one. */
export async function insertLink(tx: ScopedRepository, input: CreateShareLinkInput): Promise<{ link: ShareLinkRow; token: string }> {
  const id = generateId();
  const tokenKeyId = input.tokens.currentKeyId;
  const token = input.tokens.token(id, tokenKeyId)!;
  const [link] = await tx
    .insert(shareLinksTable)
    .values({ ...input.values, id, workspaceId: tx.workspaceId, tokenHash: hashShareToken(token), tokenKeyId })
    .returning();
  await tx.insert(auditLogs).values({
    id: generateId(),
    actorUserId: input.audit.actorUserId,
    action: "share_link.created",
    targetType: "share_link",
    targetId: id,
    ipAddress: input.audit.ipAddress ?? null,
    userAgent: input.audit.userAgent ?? null,
    metadata: input.requested,
  });
  await appendEvent(tx, {
    type: "share_link.created",
    aggregate: { id, seq: link!.eventSeq },
    actor: eventActorOf(input.audit),
    payload: {
      shareLinkId: id,
      projectId: link!.projectId,
      scopeType: link!.scopeType,
      deliverableId: link!.deliverableId,
      mode: link!.mode,
    },
  });
  return { link: link!, token };
}

/** Someone who opens the link would find something: a version the client may see. */
async function assertSomethingToShow(tx: ScopedRepository, scope: CreateShareLinkInput["values"]): Promise<void> {
  const [shown] = await tx
    .select({ id: deliverables.id })
    .from(deliverables)
    .where(
      and(
        scope.deliverableId ? eq(deliverables.id, scope.deliverableId) : eq(deliverables.projectId, scope.projectId!),
        scope.folderName ? eq(deliverables.folderName, scope.folderName) : undefined,
        isNull(deliverables.deletedAt),
        hasClientVisibleVersion(),
      ),
    )
    .limit(1);
  if (!shown) {
    throw new ApiHttpError(422, "EMPTY_SCOPE", "Nothing here is visible to the client yet. Share a version with the client first.");
  }
}

/**
 * `shareLinks.create`: the link and its audit row commit together (Invariant 9).
 * No `Idempotency-Key`: a replayed 201 would have to store the raw token, and
 * only its hash is kept at rest. Locks: the project, then the video, FOR KEY SHARE.
 */
export async function create(repo: ScopedRepository, input: CreateShareLinkInput) {
  return repo.transaction(async (tx) => {
    const { projectId, deliverableId } = input.values;
    if (projectId && (await lockProjectsOf(tx, { projectId })).length === 0) throw scopeGone();
    if (deliverableId) {
      const [video] = await tx.select({ id: deliverables.id }).from(deliverables).where(eq(deliverables.id, deliverableId)).for("key share");
      if (!video) throw scopeGone();
    }
    await assertSomethingToShow(tx, input.values);
    return insertLink(tx, input);
  });
}

export const shareLinks = { revoke, create };
