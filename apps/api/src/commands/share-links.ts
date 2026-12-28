import { createHash } from "node:crypto";
import { appendEvent, eventActorOf, type ShareTokens } from "@repo/commands";
import {
  and,
  auditLogs,
  deliverables,
  projects,
  eq,
  inLiveProject,
  latestShownScriptVersion,
  latestShownStoryboardVersion,
  scripts,
  scriptVersions,
  storyboards,
  canvases,
  canvasPublications,
  storyboardVersions,
  generateId,
  guestSessions,
  shownToClients,
  inArray,
  isNull,
  lt,
  or,
  shareLinks as shareLinksTable,
  type ScopedRepository,
} from "@repo/db";
import { shareLinkMachine, type Actor, type ShareLinkStatus } from "@repo/domain";
import type { WorkspaceStatus } from "@repo/shared";
import { ApiHttpError } from "../lib/errors.js";
import { shareScopeWire } from "../lib/media-wire.js";
import type { StoredPasscode } from "../lib/passcode.js";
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
    // Named only where there is one, so that every other link reads as it always did.
    ...(row.scriptId === null ? {} : { scriptId: row.scriptId }),
    ...(row.storyboardId === null ? {} : { storyboardId: row.storyboardId }),
    ...(row.canvasId === null ? {} : { canvasId: row.canvasId }),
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

/** Everyone who came in through the link has to enter it again. The caller holds the link. */
async function endSessions(tx: ScopedRepository, shareLinkId: string, revokedAt: Date): Promise<void> {
  const live = await tx
    .select({ id: guestSessions.id })
    .from(guestSessions)
    .where(and(eq(guestSessions.shareLinkId, shareLinkId), isNull(guestSessions.revokedAt)))
    .orderBy(guestSessions.id)
    .for("update");
  await tx.update(guestSessions).set({ revokedAt }).where(inArray(guestSessions.id, live.map((row) => row.id)));
}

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
        ? // A link to one video need not name its project, and one to a script or a board never does.
          or(
            eq(shareLinksTable.projectId, of.projectId),
            inArray(shareLinksTable.scriptId, tx.select({ id: scripts.id }).from(scripts).where(eq(scripts.projectId, of.projectId))),
            inArray(shareLinksTable.storyboardId, tx.select({ id: storyboards.id }).from(storyboards).where(eq(storyboards.projectId, of.projectId))),
            inArray(shareLinksTable.canvasId, tx.select({ id: canvases.id }).from(canvases).where(eq(canvases.projectId, of.projectId))),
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
    await endSessions(tx, existing.id, revokedAt);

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

export interface UpdateShareLink {
  readonly shareLinkId: string;
  readonly expectedRowVersion: number;
  /** Only what the caller sent. `passcode` is the hash to store, or null to ask for none. */
  readonly changes: Partial<Pick<ShareLinkRow, "label" | "expiresAt" | "canComment" | "canApprove" | "canDownload">> & {
    readonly passcode?: StoredPasscode | null;
  };
  readonly audit: AuditSource;
}

/**
 * `shareLinks.update` (B6-PLAN §5): the name, end, passcode and rights of a link,
 * in force from the guests' next request. An expired link may be given a new end; a
 * revoked one never comes back. A new passcode is asked of those already in, too.
 * Locks: `share_links` FOR UPDATE, then with a new passcode its `guest_sessions`.
 */
export async function update(repo: ScopedRepository, input: UpdateShareLink): Promise<ShareLinkRow> {
  return repo.transaction(async (tx) => {
    const [existing] = await tx.select().from(shareLinksTable).where(eq(shareLinksTable.id, input.shareLinkId)).limit(1).for("update");
    if (!existing) throw notFound();
    assertFresh("share_link", existing, input.expectedRowVersion, toShareLinkView);
    if (shareLinkStatus(existing) === "revoked") {
      throw new ApiHttpError(409, "INVALID_TRANSITION", "A revoked link cannot be changed. Create a new one.");
    }

    const { passcode, ...columns } = input.changes;
    const updated = await versioned("share_link", toShareLinkView, notFound, () =>
      tx.updateVersioned(shareLinksTable, {
        id: existing.id,
        expectedRowVersion: input.expectedRowVersion,
        set: { ...columns, ...(passcode === undefined ? {} : (passcode ?? { passcodeHash: null, passcodeAlgo: null })) },
      }),
    );
    if (passcode) await endSessions(tx, existing.id, new Date());

    await tx.insert(auditLogs).values({
      id: generateId(),
      actorUserId: input.audit.actorUserId,
      action: "share_link.updated",
      targetType: "share_link",
      targetId: existing.id,
      ipAddress: input.audit.ipAddress ?? null,
      userAgent: input.audit.userAgent ?? null,
      metadata: { changed: Object.keys(input.changes) },
    });
    return updated;
  });
}

export interface CreateShareLinkInput {
  readonly values: Omit<typeof shareLinksTable.$inferInsert, "id" | "workspaceId" | "tokenHash" | "tokenKeyId">;
  readonly tokens: ShareTokens;
  /** Written to the audit row: what the caller asked for. */
  readonly requested: { readonly scope: string; readonly mode: string; readonly assetId: string | null; readonly scriptId?: string; readonly storyboardId?: string };
  readonly audit: AuditSource;
}

/** The link with its audit row and event. The caller holds the project, and the video or script if it names one. */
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
  const [shown] = scope.canvasId
    ? await tx
        .select({ id: canvases.id })
        .from(canvases)
        .innerJoin(canvasPublications, eq(canvasPublications.id, canvases.currentPublicationId))
        .where(and(eq(canvases.id, scope.canvasId), isNull(canvasPublications.withdrawnAt)))
        .limit(1)
    : scope.storyboardId
    ? await tx
        .select({ id: storyboards.id })
        .from(storyboards)
        .innerJoin(storyboardVersions, eq(storyboardVersions.storyboardId, storyboards.id))
        .where(and(eq(storyboards.id, scope.storyboardId), isNull(storyboards.archivedAt), latestShownStoryboardVersion()))
        .limit(1)
    : scope.scriptId
    ? await tx
        .select({ id: scripts.id })
        .from(scripts)
        .innerJoin(scriptVersions, eq(scriptVersions.scriptId, scripts.id))
        .where(and(eq(scripts.id, scope.scriptId), isNull(scripts.archivedAt), latestShownScriptVersion()))
        .limit(1)
    : await tx
        .select({ id: deliverables.id })
        .from(deliverables)
        .where(
          and(
            scope.deliverableId ? eq(deliverables.id, scope.deliverableId) : eq(deliverables.projectId, scope.projectId!),
            scope.folderName ? eq(deliverables.folderName, scope.folderName) : undefined,
            isNull(deliverables.deletedAt),
            shownToClients(),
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
 * only its hash is kept at rest. Locks: the project, then the video or script, FOR KEY SHARE.
 */
export async function create(repo: ScopedRepository, input: CreateShareLinkInput) {
  return repo.transaction(async (tx) => {
    const { projectId, deliverableId, scriptId, storyboardId, canvasId } = input.values;
    if (canvasId) {
      const [canvas] = await tx.select({ projectId: canvases.projectId }).from(canvases).where(eq(canvases.id, canvasId)).limit(1);
      if (!canvas || (await lockProjectsOf(tx, { projectId: canvas.projectId })).length === 0) throw scopeGone();
      await tx.select({ id: canvases.id }).from(canvases).where(eq(canvases.id, canvasId)).for("key share");
    }
    if (projectId && (await lockProjectsOf(tx, { projectId })).length === 0) throw scopeGone();
    if (deliverableId) {
      const [video] = await tx.select({ id: deliverables.id }).from(deliverables).where(eq(deliverables.id, deliverableId)).for("key share");
      if (!video) throw scopeGone();
      // A project delete holds its videos, so this read is current.
      const [shared] = await tx
        .select({ deletedAt: projects.deletedAt })
        .from(deliverables)
        .innerJoin(projects, eq(projects.id, deliverables.projectId))
        .where(eq(deliverables.id, deliverableId))
        .limit(1);
      if (!shared || shared.deletedAt !== null) throw scopeGone();
    }
    if (scriptId) {
      const [script] = await tx.select({ projectId: scripts.projectId }).from(scripts).where(eq(scripts.id, scriptId)).limit(1);
      if (script?.projectId) await lockProjectsOf(tx, { projectId: script.projectId });
      await tx.select({ id: scripts.id }).from(scripts).where(eq(scripts.id, scriptId)).for("key share");
      const live = and(eq(scripts.id, scriptId), isNull(scripts.deletedAt), inLiveProject(scripts.projectId));
      if ((await tx.select({ id: scripts.id }).from(scripts).where(live)).length === 0) throw scopeGone();
    }
    if (storyboardId) {
      const [board] = await tx.select({ projectId: storyboards.projectId }).from(storyboards).where(eq(storyboards.id, storyboardId)).limit(1);
      if (board) await lockProjectsOf(tx, { projectId: board.projectId });
      await tx.select({ id: storyboards.id }).from(storyboards).where(eq(storyboards.id, storyboardId)).for("key share");
      const live = and(eq(storyboards.id, storyboardId), isNull(storyboards.deletedAt), inLiveProject(storyboards.projectId));
      if ((await tx.select({ id: storyboards.id }).from(storyboards).where(live)).length === 0) throw scopeGone();
    }
    await assertSomethingToShow(tx, input.values);
    return insertLink(tx, input);
  });
}

const OPENED_EVERY_MS = 5 * 60 * 1000;

/** Notes that someone saw what the link shows. Not a change of the link: `row_version` stays. */
export async function noteOpened(repo: ScopedRepository, link: Pick<ShareLinkRow, "id" | "lastOpenedAt">): Promise<void> {
  const now = Date.now();
  if (link.lastOpenedAt && now - link.lastOpenedAt.getTime() < OPENED_EVERY_MS) return;
  await repo
    .update(shareLinksTable)
    .set({ lastOpenedAt: new Date(now) })
    .where(
      and(
        eq(shareLinksTable.id, link.id),
        or(isNull(shareLinksTable.lastOpenedAt), lt(shareLinksTable.lastOpenedAt, new Date(now - OPENED_EVERY_MS))),
      ),
    );
}

export const shareLinks = { revoke, create, update };
