/** Scripts for `loadPolicyContext` (SCRIPTS-V2 §3): one query, sent only when one is asked about. */
import {
  and,
  comments,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  projects,
  publishedScriptVersion,
  scripts,
  scriptSharedWith,
  scriptVersions,
  scriptWasReviewed,
  shareLinks,
  type ScopedRepository,
} from "@repo/db";
import type { CommentFacts, ProjectFacts, ScriptFacts, ScriptVersionFacts, ShareLinkFacts } from "../policy-context.js";
import { among, anyOf } from "./conditions.js";
import { addComment, addLink, commentColumns, linkColumns } from "./rows.js";

export interface ScriptRefs {
  readonly scriptIds: readonly string[];
  readonly versionIds: readonly string[];
  /** May be about something else, or about nothing. */
  readonly commentIds: readonly string[];
  readonly linkIds: readonly string[];
  /** A person who sees only some scripts; null for everyone `isMember` says nothing about. */
  readonly sharedWith: string | null;
}

/**
 * The live scripts asked for, or above a version, comment or link asked for, with those
 * rows; what is not the script's own goes `into` the facts of the page. A script goes with
 * its project, and one without a project stands alone.
 */
export async function loadScripts(
  repo: ScopedRepository,
  refs: ScriptRefs,
  into: {
    readonly projects: Map<string, ProjectFacts>;
    readonly comments: Map<string, CommentFacts>;
    readonly links: Map<string, ShareLinkFacts>;
  },
  now: number,
) {
  const { scriptIds, versionIds, commentIds, linkIds } = refs;
  const commentScripts = repo.select({ id: comments.scriptId }).from(comments).where(inArray(comments.id, [...commentIds]));
  const commentVersions = repo.select({ id: comments.scriptVersionId }).from(comments).where(inArray(comments.id, [...commentIds]));
  const filter = anyOf(
    among(scripts.id, scriptIds),
    versionIds.length > 0
      ? inArray(scripts.id, repo.select({ id: scriptVersions.scriptId }).from(scriptVersions).where(inArray(scriptVersions.id, [...versionIds])))
      : undefined,
    commentIds.length > 0 ? inArray(scripts.id, commentScripts) : undefined,
    linkIds.length > 0
      ? inArray(scripts.id, repo.select({ id: shareLinks.scriptId }).from(shareLinks).where(inArray(shareLinks.id, [...linkIds])))
      : undefined,
  );
  const scriptFacts = new Map<string, ScriptFacts>();
  const versionFacts = new Map<string, ScriptVersionFacts>();
  if (!filter) return { scripts: scriptFacts, versions: versionFacts };

  const rows = await repo
    .select({
      id: scripts.id,
      projectId: scripts.projectId,
      clientId: projects.clientId,
      visibility: scripts.visibility,
      createdById: scripts.createdByUserId,
      archivedAt: scripts.archivedAt,
      isMember: scriptSharedWith(refs.sharedWith),
      hasHistory: scriptWasReviewed(),
      versionId: scriptVersions.id,
      publishedById: scriptVersions.createdByUserId,
      published: publishedScriptVersion(),
      reviewStatus: scriptVersions.reviewStatus,
      isClientVisible: scriptVersions.isClientVisible,
      clientDownloadEnabled: scriptVersions.clientDownloadEnabled,
      ...commentColumns,
      ...linkColumns,
    })
    .from(scripts)
    .leftJoin(projects, and(eq(projects.id, scripts.projectId), isNull(projects.deletedAt)))
    .leftJoin(
      scriptVersions,
      and(
        eq(scriptVersions.scriptId, scripts.id),
        anyOf(among(scriptVersions.id, versionIds), commentIds.length > 0 ? inArray(scriptVersions.id, commentVersions) : undefined) ??
          inArray(scriptVersions.id, []),
      ),
    )
    .leftJoin(comments, and(eq(comments.scriptId, scripts.id), inArray(comments.id, [...commentIds])))
    .leftJoin(shareLinks, and(eq(shareLinks.scriptId, scripts.id), inArray(shareLinks.id, [...linkIds])))
    .where(and(filter, isNull(scripts.deletedAt), or(isNull(scripts.projectId), isNotNull(projects.id))));

  for (const row of rows) {
    scriptFacts.set(row.id, {
      id: row.id,
      projectId: row.projectId,
      visibility: row.visibility,
      createdById: row.createdById,
      isMember: row.isMember,
      isArchived: row.archivedAt !== null,
      hasHistory: row.hasHistory,
    });
    if (row.projectId !== null) into.projects.set(row.projectId, { id: row.projectId, clientId: row.clientId });
    addComment(into.comments, row, null);
    addLink(into.links, row, now);
    if (row.versionId === null) continue;
    versionFacts.set(row.versionId, {
      id: row.versionId,
      scriptId: row.id,
      publishedById: row.publishedById,
      published: row.published,
      reviewStatus: row.reviewStatus!,
      isClientVisible: row.isClientVisible!,
      clientDownloadEnabled: row.clientDownloadEnabled!,
    });
  }
  return { scripts: scriptFacts, versions: versionFacts };
}
