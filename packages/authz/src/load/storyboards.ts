/** Storyboards for `loadPolicyContext` (STORYBOARDS-PLAN §3): one query, sent only when one is asked about. */
import {
  and,
  comments,
  eq,
  inArray,
  isNull,
  projects,
  shareLinks,
  storyboards,
  storyboardVersions,
  storyboardWasReviewed,
  type ScopedRepository,
} from "@repo/db";
import type { CommentFacts, ProjectFacts, ShareLinkFacts, StoryboardFacts, StoryboardVersionFacts } from "../policy-context.js";
import { among, anyOf } from "./conditions.js";
import { addComment, addLink, commentColumns, linkColumns } from "./rows.js";

export interface StoryboardRefs {
  readonly storyboardIds: readonly string[];
  readonly versionIds: readonly string[];
  /** May be about something else, or about nothing. */
  readonly commentIds: readonly string[];
  readonly linkIds: readonly string[];
}

/** The boards asked for, or above a version, comment or link asked for, with those rows. A board goes with its project. */
export async function loadStoryboards(
  repo: ScopedRepository,
  refs: StoryboardRefs,
  into: {
    readonly projects: Map<string, ProjectFacts>;
    readonly comments: Map<string, CommentFacts>;
    readonly links: Map<string, ShareLinkFacts>;
  },
  now: number,
) {
  const { storyboardIds, versionIds, commentIds, linkIds } = refs;
  const commentBoards = repo.select({ id: comments.storyboardId }).from(comments).where(inArray(comments.id, [...commentIds]));
  const commentVersions = repo.select({ id: comments.storyboardVersionId }).from(comments).where(inArray(comments.id, [...commentIds]));
  const filter = anyOf(
    among(storyboards.id, storyboardIds),
    versionIds.length > 0
      ? inArray(storyboards.id, repo.select({ id: storyboardVersions.storyboardId }).from(storyboardVersions).where(inArray(storyboardVersions.id, [...versionIds])))
      : undefined,
    commentIds.length > 0 ? inArray(storyboards.id, commentBoards) : undefined,
    linkIds.length > 0
      ? inArray(storyboards.id, repo.select({ id: shareLinks.storyboardId }).from(shareLinks).where(inArray(shareLinks.id, [...linkIds])))
      : undefined,
  );
  const boardFacts = new Map<string, StoryboardFacts>();
  const versionFacts = new Map<string, StoryboardVersionFacts>();
  if (!filter) return { storyboards: boardFacts, versions: versionFacts };

  const rows = await repo
    .select({
      id: storyboards.id,
      projectId: storyboards.projectId,
      clientId: projects.clientId,
      createdById: storyboards.createdById,
      archivedAt: storyboards.archivedAt,
      hasHistory: storyboardWasReviewed(),
      versionId: storyboardVersions.id,
      publishedById: storyboardVersions.publishedById,
      reviewStatus: storyboardVersions.reviewStatus,
      isClientVisible: storyboardVersions.isClientVisible,
      clientDownloadEnabled: storyboardVersions.clientDownloadEnabled,
      ...commentColumns,
      ...linkColumns,
    })
    .from(storyboards)
    .innerJoin(projects, and(eq(projects.id, storyboards.projectId), isNull(projects.deletedAt)))
    .leftJoin(
      storyboardVersions,
      and(
        eq(storyboardVersions.storyboardId, storyboards.id),
        anyOf(among(storyboardVersions.id, versionIds), commentIds.length > 0 ? inArray(storyboardVersions.id, commentVersions) : undefined) ??
          inArray(storyboardVersions.id, []),
      ),
    )
    .leftJoin(comments, and(eq(comments.storyboardId, storyboards.id), inArray(comments.id, [...commentIds])))
    .leftJoin(shareLinks, and(eq(shareLinks.storyboardId, storyboards.id), inArray(shareLinks.id, [...linkIds])))
    .where(and(filter, isNull(storyboards.deletedAt)));

  for (const row of rows) {
    boardFacts.set(row.id, {
      id: row.id,
      projectId: row.projectId,
      createdById: row.createdById,
      isArchived: row.archivedAt !== null,
      hasHistory: row.hasHistory,
    });
    into.projects.set(row.projectId, { id: row.projectId, clientId: row.clientId });
    addComment(into.comments, row, null);
    addLink(into.links, row, now);
    if (row.versionId === null) continue;
    versionFacts.set(row.versionId, {
      id: row.versionId,
      storyboardId: row.id,
      publishedById: row.publishedById!,
      reviewStatus: row.reviewStatus!,
      isClientVisible: row.isClientVisible!,
      clientDownloadEnabled: row.clientDownloadEnabled!,
    });
  }
  return { storyboards: boardFacts, versions: versionFacts };
}
