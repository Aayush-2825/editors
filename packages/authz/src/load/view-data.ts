/**
 * The content the projections render (§5.9), in at most five queries whatever
 * the page size, and one more for versions of scripts. Rows here are unfiltered: only the `to*View` functions, which
 * check `authorize` and pick fields, may turn them into a response.
 */
import { shownName } from "./mention-candidates.js";
import {
  and,
  commentMentionList,
  comments,
  deliverables,
  eq,
  inArray,
  isNull,
  or,
  projects,
  reviewRequestReviewers,
  reviewRequests,
  scripts,
  scriptVersions,
  storyboards,
  storyboardVersionFrames,
  storyboardVersions,
  users,
  versions,
  videoAnnotations,
  workspaceMembers,
  type ScopedRepository,
} from "@repo/db";
import { among, anyOf, unique } from "./conditions.js";

export interface ViewRefs {
  readonly projectIds?: readonly string[];
  /** Also loads every live version of these, for the current version and count. */
  readonly deliverableIds?: readonly string[];
  readonly versionIds?: readonly string[];
  /** Without their documents, which no projection reads. */
  readonly scriptVersionIds?: readonly string[];
  /** With their frames, as published. */
  readonly storyboardVersionIds?: readonly string[];
  readonly requestIds?: readonly string[];
  /** Also loads their replies, for the reply count. */
  readonly commentIds?: readonly string[];
  /** Every comment of these versions. */
  readonly commentVersionIds?: readonly string[];
}

export interface Person {
  readonly name: string;
  readonly role: string | null;
}

interface Annotation {
  id: string;
  frame: number;
  aspectRatio: string;
  elements: unknown[];
}

export async function loadViewData(repo: ScopedRepository, refs: ViewRefs) {
  const projectIds = unique(refs.projectIds);
  const deliverableIds = unique(refs.deliverableIds);
  const versionIds = unique(refs.versionIds);
  const scriptVersionIds = unique(refs.scriptVersionIds);
  const storyboardVersionIds = unique(refs.storyboardVersionIds);
  const requestIds = unique(refs.requestIds);
  const commentIds = unique(refs.commentIds);
  const commentVersionIds = unique(refs.commentVersionIds);
  const people = new Map<string, Person>();
  const addPerson = (id: string | null, name: string | null, role: string | null) => {
    if (id !== null && name !== null) people.set(id, { name, role });
  };

  const projectRows =
    projectIds.length > 0
      ? await repo
          .select({
            id: projects.id,
            clientId: projects.clientId,
            name: projects.name,
            description: projects.description,
            status: projects.status,
            dueAt: projects.dueAt,
          })
          .from(projects)
          .where(inArray(projects.id, projectIds))
      : [];

  const deliverableRows =
    deliverableIds.length > 0
      ? await repo
          .select()
          .from(deliverables)
          .where(and(inArray(deliverables.id, deliverableIds), isNull(deliverables.deletedAt)))
      : [];

  const versionFilter = anyOf(among(versions.id, versionIds), among(versions.deliverableId, deliverableIds));
  const versionRows = versionFilter
    ? await repo
        .select({
          version: versions,
          uploaderName: users.name,
          uploaderRole: workspaceMembers.role,
        })
        .from(versions)
        .leftJoin(users, eq(users.id, versions.uploadedBy))
        .leftJoin(workspaceMembers, eq(workspaceMembers.userId, versions.uploadedBy))
        .where(and(versionFilter, isNull(versions.deletedAt)))
    : [];

  const scriptVersionRows =
    scriptVersionIds.length > 0
      ? await repo
          .select({
            id: scriptVersions.id,
            title: scriptVersions.title,
            projectId: scripts.projectId,
            versionNumber: scriptVersions.versionNumber,
            reviewStatus: scriptVersions.reviewStatus,
            createdAt: scriptVersions.createdAt,
            rowVersion: scriptVersions.rowVersion,
          })
          .from(scriptVersions)
          .innerJoin(scripts, eq(scripts.id, scriptVersions.scriptId))
          .where(and(inArray(scriptVersions.id, scriptVersionIds), isNull(scripts.deletedAt)))
      : [];

  const storyboardVersionRows =
    storyboardVersionIds.length > 0
      ? await repo
          .select({
            id: storyboardVersions.id,
            title: storyboardVersions.title,
            aspectRatio: storyboardVersions.aspectRatio,
            projectId: storyboards.projectId,
            versionNumber: storyboardVersions.versionNumber,
            reviewStatus: storyboardVersions.reviewStatus,
            clientDownloadEnabled: storyboardVersions.clientDownloadEnabled,
            createdAt: storyboardVersions.createdAt,
            rowVersion: storyboardVersions.rowVersion,
          })
          .from(storyboardVersions)
          .innerJoin(storyboards, eq(storyboards.id, storyboardVersions.storyboardId))
          .where(and(inArray(storyboardVersions.id, storyboardVersionIds), isNull(storyboards.deletedAt)))
      : [];

  // What a client or guest may be shown of a frame: no notes (they are not copied) and no links.
  const storyboardFrameRows =
    storyboardVersionIds.length > 0
      ? await repo
          .select({
            versionId: storyboardVersionFrames.storyboardVersionId,
            id: storyboardVersionFrames.frameId,
            shotNumber: storyboardVersionFrames.shotNumber,
            caption: storyboardVersionFrames.caption,
            durationMs: storyboardVersionFrames.durationMs,
            imageId: storyboardVersionFrames.imageId,
          })
          .from(storyboardVersionFrames)
          .where(inArray(storyboardVersionFrames.storyboardVersionId, storyboardVersionIds))
          .orderBy(storyboardVersionFrames.ordinal)
      : [];

  const requestFilter = anyOf(
    among(reviewRequests.id, requestIds),
    versionIds.length > 0
      ? and(eq(reviewRequests.status, "open"), inArray(reviewRequests.versionId, versionIds))
      : undefined,
    // The client-stage requests that decide the status clients and guests see.
    and(
      eq(reviewRequests.stage, "client"),
      inArray(reviewRequests.status, ["open", "changes_requested"]),
      anyOf(
        among(reviewRequests.versionId, versionIds),
        among(reviewRequests.deliverableId, deliverableIds),
        among(reviewRequests.scriptVersionId, scriptVersionIds),
        among(reviewRequests.storyboardVersionId, storyboardVersionIds),
      ) ?? inArray(reviewRequests.id, []),
    ),
  );
  const requestRows = requestFilter
    ? await repo
        .select({
          request: reviewRequests,
          seatId: reviewRequestReviewers.id,
          seatUserId: reviewRequestReviewers.userId,
          seatGuestEmail: reviewRequestReviewers.guestEmail,
          seatState: reviewRequestReviewers.state,
          userId: users.id,
          userName: users.name,
          userRole: workspaceMembers.role,
        })
        .from(reviewRequests)
        .leftJoin(reviewRequestReviewers, eq(reviewRequestReviewers.requestId, reviewRequests.id))
        // The reviewer of each seat and the requester, in the same query.
        .leftJoin(
          users,
          or(eq(users.id, reviewRequestReviewers.userId), eq(users.id, reviewRequests.requestedBy)),
        )
        .leftJoin(workspaceMembers, eq(workspaceMembers.userId, users.id))
        .where(requestFilter)
    : [];

  const commentFilter = anyOf(
    among(comments.id, commentIds),
    among(comments.parentId, commentIds),
    among(comments.versionId, commentVersionIds),
  );
  const commentRows = commentFilter
    ? await repo
        .select({
          comment: comments,
          authorName: users.name,
          authorRole: workspaceMembers.role,
          mentioned: commentMentionList(),
          annotationId: videoAnnotations.id,
          annotationFrame: videoAnnotations.frameNumber,
          annotationAspectRatio: videoAnnotations.aspectRatio,
          annotationElements: videoAnnotations.elements,
        })
        .from(comments)
        .leftJoin(users, eq(users.id, comments.authorUserId))
        .leftJoin(workspaceMembers, eq(workspaceMembers.userId, comments.authorUserId))
        .leftJoin(videoAnnotations, eq(videoAnnotations.commentId, comments.id))
        .where(commentFilter)
    : [];

  const versionMap = new Map(
    versionRows.map((row) => {
      addPerson(row.version.uploadedBy, row.uploaderName, row.uploaderRole);
      return [row.version.id, row.version] as const;
    }),
  );

  type RequestRow = (typeof requestRows)[number];
  type Seat = { userId: string | null; guestEmail: string | null; state: NonNullable<RequestRow["seatState"]> };
  const requests = new Map<string, RequestRow["request"] & { reviewers: Map<string, Seat> }>();
  for (const row of requestRows) {
    addPerson(row.userId, row.userName, row.userRole);
    let request = requests.get(row.request.id);
    if (!request) {
      request = { ...row.request, reviewers: new Map() };
      requests.set(request.id, request);
    }
    if (row.seatId !== null) {
      request.reviewers.set(row.seatId, {
        userId: row.seatUserId,
        guestEmail: row.seatGuestEmail,
        state: row.seatState!,
      });
    }
  }

  const commentMap = new Map<string, (typeof commentRows)[number]["comment"] & { annotations: Annotation[] }>();
  const mentions = new Map<string, { userId: string; name: string }[]>();
  for (const row of commentRows) {
    if (row.mentioned) mentions.set(row.comment.id, row.mentioned.map(({ userId, name }) => ({ userId, name: shownName(name) })));
    addPerson(row.comment.authorUserId, row.authorName, row.authorRole);
    let comment = commentMap.get(row.comment.id);
    if (!comment) {
      comment = { ...row.comment, annotations: [] };
      commentMap.set(comment.id, comment);
    }
    if (row.annotationId !== null) {
      comment.annotations.push({
        id: row.annotationId,
        frame: row.annotationFrame!,
        aspectRatio: row.annotationAspectRatio!,
        elements: row.annotationElements!,
      });
    }
  }

  return {
    mentions,
    projects: new Map(projectRows.map((row) => [row.id, row])),
    deliverables: new Map(deliverableRows.map((row) => [row.id, row])),
    versions: versionMap,
    scriptVersions: new Map(scriptVersionRows.map((row) => [row.id, row])),
    storyboardVersions: new Map(storyboardVersionRows.map((row) => [row.id, row])),
    storyboardFrames: storyboardFrameRows,
    requests,
    comments: commentMap,
    people,
  };
}

export type ViewData = Awaited<ReturnType<typeof loadViewData>>;
