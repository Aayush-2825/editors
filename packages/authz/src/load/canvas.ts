/** Canvases for `loadPolicyContext` (CANVAS-MODE-PLAN §5): sent only when a publication, comment or link may be about one. */
import {
  and,
  canvases,
  canvasPublicationItems,
  canvasPublications,
  comments,
  eq,
  inArray,
  isNull,
  or,
  projects,
  shareLinks,
  type ScopedRepository,
} from "@repo/db";
import type { CanvasPublicationFacts, CommentFacts, ProjectFacts, ShareLinkFacts } from "../policy-context.js";
import { anyOf } from "./conditions.js";
import { addComment, addLink, commentColumns, linkColumns } from "./rows.js";

export async function loadCanvases(
  repo: ScopedRepository,
  refs: { readonly publicationIds: readonly string[]; readonly commentIds: readonly string[]; readonly linkIds: readonly string[] },
  into: {
    readonly projects: Map<string, ProjectFacts>;
    readonly comments: Map<string, CommentFacts>;
    readonly links: Map<string, ShareLinkFacts>;
  },
  now: number,
): Promise<Map<string, CanvasPublicationFacts>> {
  const { publicationIds, commentIds, linkIds } = refs;
  const facts = new Map<string, CanvasPublicationFacts>();
  const commentPublications = repo.select({ id: comments.canvasPublicationId }).from(comments).where(inArray(comments.id, [...commentIds]));
  const filter = anyOf(
    publicationIds.length > 0
      ? inArray(canvases.id, repo.select({ id: canvasPublications.canvasId }).from(canvasPublications).where(inArray(canvasPublications.id, [...publicationIds])))
      : undefined,
    commentIds.length > 0 ? inArray(canvases.id, repo.select({ id: comments.canvasId }).from(comments).where(inArray(comments.id, [...commentIds]))) : undefined,
    linkIds.length > 0 ? inArray(canvases.id, repo.select({ id: shareLinks.canvasId }).from(shareLinks).where(inArray(shareLinks.id, [...linkIds]))) : undefined,
  );
  if (!filter) return facts;

  const rows = await repo
    .select({
      projectId: canvases.projectId,
      clientId: projects.clientId,
      currentId: canvases.currentPublicationId,
      publicationId: canvasPublications.id,
      withdrawnAt: canvasPublications.withdrawnAt,
      publicationClientId: canvasPublications.clientId,
      ...commentColumns,
      ...linkColumns,
    })
    .from(canvases)
    .innerJoin(projects, and(eq(projects.id, canvases.projectId), isNull(projects.deletedAt)))
    .leftJoin(
      canvasPublications,
      and(
        eq(canvasPublications.canvasId, canvases.id),
        anyOf(
          publicationIds.length > 0 ? inArray(canvasPublications.id, [...publicationIds]) : undefined,
          commentIds.length > 0 ? inArray(canvasPublications.id, commentPublications) : undefined,
        ) ?? inArray(canvasPublications.id, []),
      ),
    )
    .leftJoin(comments, and(eq(comments.canvasId, canvases.id), inArray(comments.id, [...commentIds])))
    .leftJoin(shareLinks, and(eq(shareLinks.canvasId, canvases.id), inArray(shareLinks.id, [...linkIds])))
    .where(filter);

  // A canvas link opens the videos of what is published now, so those are read with it.
  const linked = rows.filter((row) => row.linkId !== null && row.currentId !== null).map((row) => row.currentId!);
  const shown =
    linked.length === 0
      ? []
      : await repo
          .select({ publicationId: canvasPublicationItems.publicationId, deliverableId: canvasPublicationItems.deliverableId, versionId: canvasPublicationItems.versionId })
          .from(canvasPublicationItems)
          // A link opens nothing of a publication that was withdrawn, or made for another company.
          .innerJoin(canvasPublications, and(eq(canvasPublications.id, canvasPublicationItems.publicationId), isNull(canvasPublications.withdrawnAt)))
          .innerJoin(projects, and(eq(projects.id, canvasPublications.projectId), or(eq(canvasPublications.clientId, projects.clientId), and(isNull(canvasPublications.clientId), isNull(projects.clientId)))))
          .where(inArray(canvasPublicationItems.publicationId, linked));

  for (const row of rows) {
    into.projects.set(row.projectId, { id: row.projectId, clientId: row.clientId });
    addComment(into.comments, row, null, row.projectId);
    if (row.linkId !== null) {
      const items = shown.filter((item) => item.publicationId === row.currentId).flatMap((item) => (item.deliverableId ? [item.deliverableId, item.versionId!] : []));
      addLink(into.links, row, now, { canvasProjectId: row.projectId, canvasItems: new Set(items) });
    }
    if (row.publicationId === null) continue;
    facts.set(row.publicationId, {
      id: row.publicationId,
      projectId: row.projectId,
      isCurrent: row.publicationId === row.currentId && row.withdrawnAt === null,
      clientId: row.publicationClientId,
    });
  }
  return facts;
}
