/**
 * Changes to a script (SCRIPTS-V2-PLAN §3–§5). None of them touches its text: that is the live
 * server's (SV1b). Each locks the script's row and asks `authorize` again below the lock, with
 * what is committed by then.
 *
 * Lock order (MASTER §5): member rows → projects → scripts → review_requests → script_versions.
 */
import { authorize, loadPolicyContext, type Actor, type PolicyContext, type ResourceAction } from "@repo/authz";
import { appendEvent, eventActorOf, lockSubject, replaceScriptVersions, ReviewNotFoundError } from "@repo/commands";
import {
  and,
  eq,
  generateId,
  inArray,
  insertScriptVersion,
  isNull,
  not,
  scriptMembers,
  scripts,
  scriptVersions,
  scriptWasReviewed,
  workspaceMembers,
  writeAuditLog,
  type ScopedRepository,
  asc,
  canvases,
  canvasItems,
  comments,
  or,
} from "@repo/db";
import { REVIEW_OPEN_CODE, REVIEW_OPEN_REASON, type CreateScriptInput, type ScriptSnapshot, type ScriptVersionReason, type ScriptVisibility, type UpdateScriptInput } from "@repo/shared";
import { ApiHttpError } from "../lib/errors.js";
import { assertAllowed } from "../middleware/authz.js";
import { lockProjectsOf } from "./project-locks.js";
import { removeCards } from "./canvas.js";
import { assertFresh, versioned, type AuditSource } from "./support.js";

type ScriptRow = typeof scripts.$inferSelect;
/** Who acts, as `authorize` and the audit know them. */
export interface ScriptCaller {
  readonly actor: Actor;
  readonly audit: AuditSource & { readonly actorUserId: string };
}

export const scriptGone = () => new ApiHttpError(404, "SCRIPT_NOT_FOUND", "Script not found.");
export const versionGone = () => new ApiHttpError(404, "VERSION_NOT_FOUND", "Version not found.");
export const projectGone = () => new ApiHttpError(404, "PROJECT_NOT_FOUND", "Project not found.");
export const scriptArchived = () => new ApiHttpError(409, "SCRIPT_ARCHIVED", "This script is archived. Put it back first.");
const reviewed = () => new ApiHttpError(409, "SCRIPT_HAS_REVIEW_HISTORY", "This script has been reviewed, so it stays in its project.");
const setByReview = () => new ApiHttpError(409, "STATUS_SET_BY_REVIEW", "Approved is set when a review is approved.");
const notOnTeam = () => new ApiHttpError(422, "SCRIPT_MEMBER_INVALID", "A script is shared with people of the team only.");

/** What an answer to an old copy shows of the script: no document state, and none of its text. */
const toStale = (row: ScriptRow) => ({ ...row, yjsState: undefined, yjsStateBin: undefined, plainText: undefined });

/**
 * Throws unless allowed. One hidden from the caller answers as one that never was, and an
 * archived one says that it is.
 */
export function assertScriptAllowed(policy: PolicyContext, scriptId: string, action: ResourceAction<"script">): void {
  const decision = authorize(policy, { kind: "script", id: scriptId }, action);
  if (decision.allow) return;
  if (decision.status === 404) throw scriptGone();
  if (decision.reason === "state" && decision.code === undefined) {
    throw action === "unarchive"
      ? new ApiHttpError(409, "SCRIPT_NOT_ARCHIVED", "This script is not archived.")
      : scriptArchived();
  }
  assertAllowed(decision);
}

/** `script` actions are judged on the row as it is under its lock. */
async function lockScript(tx: ScopedRepository, { actor }: ScriptCaller, scriptId: string, action: ResourceAction<"script">): Promise<ScriptRow> {
  const [row] = await tx.select().from(scripts).where(and(eq(scripts.id, scriptId), isNull(scripts.deletedAt))).for("update");
  if (!row) throw scriptGone();
  await assertScript(tx, actor, scriptId, action);
  return row;
}

async function assertScript(tx: ScopedRepository, actor: Actor, scriptId: string, action: ResourceAction<"script">) {
  assertScriptAllowed(await loadPolicyContext(tx, actor, { scriptIds: [scriptId] }), scriptId, action);
}

/** Of these people, those on the team, their rows kept from going until the commit. */
async function lockTeam(tx: ScopedRepository, userIds: readonly string[]): Promise<string[]> {
  if (userIds.length === 0) return [];
  const rows = await tx
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(and(inArray(workspaceMembers.userId, [...userIds]), not(eq(workspaceMembers.role, "client_reviewer"))))
    .orderBy(workspaceMembers.id)
    .for("key share");
  return rows.map((row) => row.userId);
}

/** Makes `script_members` hold these people and no others. The caller holds the script's lock. */
async function replaceMembers(tx: ScopedRepository, scriptId: string, userIds: readonly string[]) {
  const before = (await tx.select({ userId: scriptMembers.userId }).from(scriptMembers).where(eq(scriptMembers.scriptId, scriptId))).map((row) => row.userId);
  const added = userIds.filter((id) => !before.includes(id));
  const removed = before.filter((id) => !userIds.includes(id));
  if (removed.length > 0) await tx.delete(scriptMembers).where(and(eq(scriptMembers.scriptId, scriptId), inArray(scriptMembers.userId, removed)));
  if (added.length > 0) await tx.insert(scriptMembers).values(added.map((userId) => ({ workspaceId: tx.workspaceId, scriptId, userId })));
  return { added, removed };
}

const writeAudit = (tx: ScopedRepository, { audit }: ScriptCaller, action: string, scriptId: string, metadata: Record<string, unknown> = {}) =>
  writeAuditLog(tx, { ...audit, workspaceId: tx.workspaceId, action, targetType: "script", targetId: scriptId, metadata });

const update = (tx: ScopedRepository, row: ScriptRow, set: Partial<typeof scripts.$inferInsert>) =>
  versioned("script", toStale, scriptGone, () =>
    tx.updateVersioned(scripts, { id: row.id, expectedRowVersion: row.rowVersion, set: { ...set, updatedAt: new Date() } }),
  );

const unique = (ids: readonly string[]) => [...new Set(ids)];
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id) => b.includes(id));

export interface ScriptAccessInput {
  readonly visibility: ScriptVisibility;
  readonly userIds: readonly string[];
}

/**
 * A board holds only things of its own project, so a script that moves takes its cards off the
 * one it leaves, the cards of notes on it too, and their arrows with them. Scripts come before
 * canvases in the lock order.
 */
async function leaveBoards(tx: ScopedRepository, scriptId: string): Promise<void> {
  const theirs = or(eq(canvasItems.scriptId, scriptId), inArray(canvasItems.commentId, tx.select({ id: comments.id }).from(comments).where(eq(comments.scriptId, scriptId))))!;
  const cards = tx.select({ canvasId: canvasItems.canvasId }).from(canvasItems).where(theirs);
  await tx.select({ id: canvases.id }).from(canvases).where(inArray(canvases.id, cards)).orderBy(asc(canvases.id)).for("share");
  await removeCards(tx, theirs);
}

export const scriptCommands = {
  /** The caller has been allowed `create_script`, and `view` of the project. */
  create: (repo: ScopedRepository, caller: ScriptCaller, { allowedUserIds, ...input }: CreateScriptInput): Promise<ScriptRow> =>
    repo.transaction(async (tx) => {
      const people = unique(allowedUserIds ?? []);
      if ((await lockTeam(tx, people)).length < people.length) throw notOnTeam();
      if (input.projectId && (await lockProjectsOf(tx, { projectId: input.projectId })).length === 0) throw projectGone();
      const id = generateId();
      const [created] = await tx
        .insert(scripts)
        .values({ ...input, id, workspaceId: tx.workspaceId, allowedUserIds: people, createdByUserId: caller.audit.actorUserId })
        .returning();
      await replaceMembers(tx, id, people);
      await writeAudit(tx, caller, "script.created", id);
      return created!;
    }),

  /**
   * Everything but its text. `access` says whether who may open it changed. Whom it is shared
   * with, as the present web app sends it, is `setAccess`'s and asks its right.
   */
  update: (repo: ScopedRepository, caller: ScriptCaller, scriptId: string, input: UpdateScriptInput): Promise<{ script: ScriptRow; accessChanged: boolean }> =>
    repo.transaction(async (tx) => {
      const { title, projectId, visibility, allowedUserIds, hook, targetPlatform, targetDurationSeconds, productionStatus, expectedRowVersion } = input;
      const team = await lockTeam(tx, unique(allowedUserIds ?? []));
      if (projectId && (await lockProjectsOf(tx, { projectId })).length === 0) throw projectGone();
      const row = await lockScript(tx, caller, scriptId, "update");
      if (expectedRowVersion !== undefined) assertFresh("script", row, expectedRowVersion, toStale);
      if (productionStatus === "approved" && row.productionStatus !== "approved") {
        throw setByReview();
      }

      const moves = projectId !== undefined && projectId !== row.projectId;
      if (moves && (await wasReviewed(tx, scriptId))) throw reviewed();
      const shares =
        (visibility !== undefined && visibility !== row.visibility) ||
        (allowedUserIds !== undefined && !sameSet(unique(allowedUserIds), row.allowedUserIds));
      let sharing: Partial<ScriptRow> = {};
      if (shares) {
        await assertScript(tx, caller.actor, scriptId, "manage_access");
        const people = unique(allowedUserIds ?? row.allowedUserIds);
        // The old list keeps people who have left; they are sent back with it and get nothing.
        if (allowedUserIds !== undefined && people.some((id) => !team.includes(id) && !row.allowedUserIds.includes(id))) throw notOnTeam();
        sharing = await share(tx, caller, row, { visibility: visibility ?? row.visibility, userIds: allowedUserIds === undefined ? null : people.filter((id) => team.includes(id)) });
      }
      if (moves) await leaveBoards(tx, scriptId);
      if (moves) await writeAudit(tx, caller, "script.moved", scriptId, { from: row.projectId, to: projectId });

      const script = await update(tx, row, {
        ...sharing,
        ...(title !== undefined ? { title } : {}),
        ...(moves ? { projectId } : {}),
        ...(hook !== undefined ? { hook } : {}),
        ...(targetPlatform !== undefined ? { targetPlatform } : {}),
        ...(targetDurationSeconds !== undefined ? { targetDurationSeconds } : {}),
        ...(productionStatus !== undefined ? { productionStatus } : {}),
      });
      return { script, accessChanged: moves || shares };
    }),

  setAccess: (repo: ScopedRepository, caller: ScriptCaller, scriptId: string, input: ScriptAccessInput, expectedRowVersion: number): Promise<ScriptRow> =>
    repo.transaction(async (tx) => {
      const people = unique(input.userIds);
      const team = await lockTeam(tx, people);
      const row = await lockScript(tx, caller, scriptId, "manage_access");
      assertFresh("script", row, expectedRowVersion, toStale);
      if (team.length < people.length) throw notOnTeam();
      return update(tx, row, await share(tx, caller, row, { visibility: input.visibility, userIds: people }));
    }),

  setArchived: (repo: ScopedRepository, caller: ScriptCaller, scriptId: string, archived: boolean, expectedRowVersion: number): Promise<ScriptRow> =>
    repo.transaction(async (tx) => {
      const row = await lockScript(tx, caller, scriptId, archived ? "archive" : "unarchive");
      assertFresh("script", row, expectedRowVersion, toStale);
      await writeAudit(tx, caller, archived ? "script.archived" : "script.unarchived", scriptId);
      return update(tx, row, { archivedAt: archived ? new Date() : null });
    }),

  /** Soft: the row and its versions stay. One that was reviewed is refused by `authorize`. */
  remove: (repo: ScopedRepository, caller: ScriptCaller, scriptId: string, expectedRowVersion: number): Promise<void> =>
    repo.transaction(async (tx) => {
      const row = await lockScript(tx, caller, scriptId, "delete");
      assertFresh("script", row, expectedRowVersion, toStale);
      await writeAudit(tx, caller, "script.deleted", scriptId);
      await update(tx, row, { deletedAt: new Date() });
    }),

  /**
   * Fixes the text, as the live server gave it, under the next number. Published by a person it
   * takes the place of the older ones and closes their review; a copy (`reason`) replaces nothing.
   */
  publish: (
    repo: ScopedRepository,
    caller: ScriptCaller,
    scriptId: string,
    input: ScriptSnapshot & { readonly label: string; readonly reason: ScriptVersionReason },
  ) =>
    repo.transaction(async (tx) => {
      const script = await lockScript(tx, caller, scriptId, "publish_version");
      const version = await insertScriptVersion(tx, { ...input, scriptId, createdByUserId: caller.audit.actorUserId });
      if (!version) throw scriptGone();
      const { id: versionId, versionNumber } = version;
      const published = input.reason === "manual";
      const supersededRequestIds = published ? await replaceScriptVersions(tx, version, caller.audit) : [];
      await writeAudit(tx, caller, "script.version_published", scriptId, { versionId, versionNumber });
      if (published) {
        await appendEvent(tx, {
          type: "script.version_published",
          aggregate: { id: versionId, seq: 0 },
          actor: eventActorOf(caller.audit),
          payload: { scriptId, versionId, projectId: script.projectId, versionNumber, supersededRequestIds },
        });
      }
      return version;
    }),

  /**
   * Shows a published version to the client, or hides it, on the copy its maker saw. Hiding is
   * refused while the client is being asked: that request names people who could no longer open it.
   */
  setClientVisible: (repo: ScopedRepository, caller: ScriptCaller, versionId: string, isClientVisible: boolean, expectedRowVersion: number) =>
    repo.transaction(async (tx) => {
      const { script, version, request } = await lockSubject(tx, { kind: "script_version", versionId }).catch((error: unknown) => {
        throw error instanceof ReviewNotFoundError ? versionGone() : error;
      });
      assertAllowed(authorize(await loadPolicyContext(tx, caller.actor, { scriptVersionIds: [versionId] }), { kind: "script_version", id: versionId }, "set_client_visible"));
      const toWire = ({ id, isClientVisible, rowVersion }: Pick<typeof version, "id" | "isClientVisible" | "rowVersion">) => ({ id, isClientVisible, rowVersion });
      assertFresh("script_version", version, expectedRowVersion, toWire);
      if (!isClientVisible && request?.stage === "client") throw new ApiHttpError(409, REVIEW_OPEN_CODE, REVIEW_OPEN_REASON);
      if (version.isClientVisible === isClientVisible) return toWire(version);
      const updated = await tx.updateVersioned(scriptVersions, { id: versionId, expectedRowVersion, set: { isClientVisible } });
      await writeAudit(tx, caller, "script.client_visibility_changed", script.id, { versionId, before: version.isClientVisible, after: isClientVisible });
      return toWire(updated);
    }),

  /** The one click of before SV5, for the present web app: it does not speak over a review. */
  assertApprovedByHand: async (tx: ScopedRepository, scriptId: string): Promise<void> => {
    await tx.select({ id: scripts.id }).from(scripts).where(eq(scripts.id, scriptId)).for("update");
    if (await wasReviewed(tx, scriptId)) throw setByReview();
  },

  /** Under the lock of the script: a request that is being made holds its row too. */
  assertMayMove: async (tx: ScopedRepository, script: Pick<ScriptRow, "id" | "archivedAt">): Promise<void> => {
    if (script.archivedAt !== null) throw scriptArchived();
    if (await wasReviewed(tx, script.id)) throw reviewed();
  },
};

async function wasReviewed(tx: ScopedRepository, scriptId: string): Promise<boolean> {
  return (await tx.select({ id: scripts.id }).from(scripts).where(and(eq(scripts.id, scriptId), scriptWasReviewed()))).length > 0;
}

/** Writes the people, and gives the columns that go with them; the old list follows for the present web app. */
async function share(tx: ScopedRepository, caller: ScriptCaller, row: ScriptRow, to: { visibility: ScriptVisibility; userIds: readonly string[] | null }) {
  const { added, removed } = to.userIds === null ? { added: [], removed: [] } : await replaceMembers(tx, row.id, to.userIds);
  await writeAudit(tx, caller, "script.access_changed", row.id, { before: row.visibility, after: to.visibility, added, removed });
  return { visibility: to.visibility, ...(to.userIds === null ? {} : { allowedUserIds: [...to.userIds] }) };
}
