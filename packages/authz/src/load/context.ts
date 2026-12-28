/**
 * `loadPolicyContext` (ARCHITECTURE §5.4): everything `authorize` reads, for a
 * whole page of resources, in at most five queries (six with the actor's own),
 * and one more each when containers or raw items of the hierarchy, or scripts, are asked about.
 * Parent rows are reached with scoped subqueries, so the number of queries never
 * depends on the number of rows. Only the scripts wait for another query: a comment, a
 * request or a link does not say in advance that it is about one.
 */
import {
  and,
  assignedRaw,
  comments,
  deliverables,
  editorLedgerEntries,
  eq,
  inArray,
  isNull,
  payoutRequests,
  projects,
  reviewRequestReviewers,
  reviewRequests,
  shareLinks,
  tasks,
  versions,
  workflowStatuses,
  workspaceMembers,
  workspaces,
  type ScopedRepository,
} from "@repo/db";
import type { Actor } from "../actor.js";
import type {
  CommentFacts,
  DeliverableFacts,
  MemberFacts,
  PayoutRequestFacts,
  PolicyContext,
  ProjectFacts,
  ProjectFileFacts,
  RawFolderFacts,
  ReviewerSeat,
  ReviewRequestFacts,
  ShareLinkFacts,
  TaskFacts,
  VersionFacts,
} from "../policy-context.js";
import { cachedGrants, loadActor, NO_GRANTS, type Grants } from "./actor.js";
import { among, anyOf, unique } from "./conditions.js";
import { loadDeleted } from "./deleted.js";
import { addComment, addLink, commentColumns, linkColumns } from "./rows.js";
import { placedProjectCondition } from "./scope.js";
import { loadScripts } from "./scripts.js";
import { loadStoryboards } from "./storyboards.js";
import { loadCanvases } from "./canvas.js";
import { loadChat } from "./chat.js";

/** The resources a request or list page is about. */
export interface PolicyRefs {
  readonly projectIds?: readonly string[];
  readonly taskIds?: readonly string[];
  readonly deliverableIds?: readonly string[];
  readonly versionIds?: readonly string[];
  readonly requestIds?: readonly string[];
  readonly shareLinkIds?: readonly string[];
  readonly commentIds?: readonly string[];
  /** Every comment of these versions (and the versions themselves). */
  readonly commentVersionIds?: readonly string[];
  readonly scriptIds?: readonly string[];
  readonly scriptVersionIds?: readonly string[];
  readonly storyboardIds?: readonly string[];
  readonly storyboardVersionIds?: readonly string[];
  /** Projects whose canvas is asked about. */
  readonly canvasIds?: readonly string[];
  readonly canvasPublicationIds?: readonly string[];
  readonly channelIds?: readonly string[];
  /** `messages.id`; their channels come with them. */
  readonly messageIds?: readonly string[];
  readonly payoutRequestIds?: readonly string[];
  /** `workspace_members.id`. */
  readonly memberIds?: readonly string[];
  /** `project_containers.id`. */
  readonly containerIds?: readonly string[];
  /** `raw_folders.id`. */
  readonly rawFolderIds?: readonly string[];
  /** `project_files.id`. */
  readonly projectFileIds?: readonly string[];
  /** Soft-deleted items, each `<kind>:<id>` (`DELETED_KINDS`). */
  readonly deletedIds?: readonly string[];
}

/**
 * D2, locked to required for Gate 1. A per-workspace setting is deferred
 * (ARCHITECTURE D2); this is the one place it would be read from.
 */
const REQUIRE_INTERNAL_REVIEW = true;

function emptyContext(actor: Actor, workspaceId: string): PolicyContext {
  return {
    actor,
    workspace: {
      id: workspaceId,
      status: "active",
      requireInternalReview: REQUIRE_INTERNAL_REVIEW,
      ownerUserIds: [],
      currentEpoch: null,
    },
    ...NO_GRANTS,
    projects: new Map(),
    tasks: new Map(),
    deliverables: new Map(),
    versions: new Map(),
    scripts: new Map(),
    scriptVersions: new Map(),
    storyboards: new Map(),
    storyboardVersions: new Map(),
    canvasPublications: new Map(),
    channels: new Map(),
    messages: new Map(),
    reviewRequests: new Map(),
    openRequestByVersion: new Map(),
    comments: new Map(),
    shareLinks: new Map(),
    payoutRequests: new Map(),
    members: new Map(),
    containers: new Map(),
    rawFolders: new Map(),
    projectFiles: new Map(),
    deleted: new Map(),
  };
}

/**
 * Loads the context for `refs`. If the actor's `permission_epoch` is out of
 * date, the actor and grants are reloaded first (§5.8), so decide with the
 * returned `ctx`, not with the actor passed in. Platform admins and system
 * actors load no tenant rows (D17, §5.1): every resource is missing for them.
 */
export async function loadPolicyContext(
  repo: ScopedRepository,
  actor: Actor,
  refs: PolicyRefs = {},
): Promise<PolicyContext> {
  if (actor.kind === "platform_admin" || actor.kind === "system") {
    return emptyContext(actor, repo.workspaceId);
  }
  if (actor.workspaceId !== repo.workspaceId) {
    throw new Error("loadPolicyContext: the actor belongs to another workspace than the repository");
  }

  const projectIds = unique([...(refs.projectIds ?? []), ...(refs.canvasIds ?? [])]);
  const taskIds = unique(refs.taskIds);
  const deliverableIds = unique(refs.deliverableIds);
  const versionIds = unique(refs.versionIds);
  const requestIds = unique(refs.requestIds);
  const commentIds = unique(refs.commentIds);
  const commentVersionIds = unique(refs.commentVersionIds);
  const scriptVersionIds = unique(refs.scriptVersionIds);
  const storyboardVersionIds = unique(refs.storyboardVersionIds);
  const payoutIds = unique(refs.payoutRequestIds);
  const memberIds = unique(refs.memberIds);
  const linkIds = unique([...(refs.shareLinkIds ?? []), actor.kind === "guest" ? actor.shareLinkId : null]);
  const userId = actor.kind === "guest" ? null : actor.userId;

  // 1. Workspace, its owners, the actor's current epoch, asked-for members and payout requests.
  const memberFilter = anyOf(
    eq(workspaceMembers.role, "agency_owner"),
    userId === null ? undefined : eq(workspaceMembers.userId, userId),
    among(workspaceMembers.id, memberIds),
  );
  const workspaceRows = await repo
    .select({
      status: workspaces.status,
      memberId: workspaceMembers.id,
      memberUserId: workspaceMembers.userId,
      memberRole: workspaceMembers.role,
      memberEpoch: workspaceMembers.permissionEpoch,
      payoutId: payoutRequests.id,
      payoutRequesterId: payoutRequests.editorUserId,
      payoutStatus: payoutRequests.status,
    })
    .from(workspaces)
    .leftJoin(workspaceMembers, memberFilter)
    .leftJoin(payoutRequests, inArray(payoutRequests.id, payoutIds));
  const [workspace] = workspaceRows;
  if (!workspace) throw new Error("loadPolicyContext: workspace not found");

  let current: Actor = actor;
  let currentEpoch: number | null = null;
  if (actor.kind !== "guest") {
    currentEpoch = workspaceRows.find((r) => r.memberUserId === actor.userId)?.memberEpoch ?? null;
    if (currentEpoch !== actor.epoch) {
      // A removed member reloads to `null`: nothing is visible to them.
      const reloaded = await loadActor(repo, { userId: actor.userId });
      if (!reloaded || reloaded.kind === "platform_admin") return emptyContext(actor, repo.workspaceId);
      current = reloaded;
    }
  }

  let grants: Grants = NO_GRANTS;
  if (current.kind === "member" || current.kind === "client") {
    let cached = cachedGrants(current);
    if (!cached) {
      const loaded = await loadActor(repo, { userId: current.userId });
      cached = loaded ? cachedGrants(loaded) : undefined;
    }
    grants = cached ?? NO_GRANTS;
  }

  // The versions asked for, directly or through a comment or a request.
  const requestedVersion = (column: Parameters<typeof among>[0]) =>
    anyOf(
      among(column, [...versionIds, ...commentVersionIds]),
      commentIds.length > 0
        ? inArray(column, repo.select({ id: comments.versionId }).from(comments).where(inArray(comments.id, commentIds)))
        : undefined,
      requestIds.length > 0
        ? inArray(
            column,
            repo.select({ id: reviewRequests.versionId }).from(reviewRequests).where(inArray(reviewRequests.id, requestIds)),
          )
        : undefined,
    );

  // Deliverables asked for, or above a requested version, or shared by a link.
  const versionAbove = requestedVersion(versions.id);
  const neededDeliverable = (column: Parameters<typeof among>[0]) =>
    anyOf(
      among(column, deliverableIds),
      versionAbove
        ? inArray(column, repo.select({ id: versions.deliverableId }).from(versions).where(versionAbove))
        : undefined,
      linkIds.length > 0
        ? inArray(column, repo.select({ id: shareLinks.deliverableId }).from(shareLinks).where(inArray(shareLinks.id, linkIds)))
        : undefined,
    );

  // Tasks asked for, directly or through a comment on one.
  const requestedTask = anyOf(
    among(tasks.id, taskIds),
    commentIds.length > 0
      ? inArray(tasks.id, repo.select({ id: comments.taskId }).from(comments).where(inArray(comments.id, commentIds)))
      : undefined,
  );

  const deliverableFilter = neededDeliverable(deliverables.id);
  const taskFilter = anyOf(
    requestedTask,
    deliverableFilter
      ? inArray(tasks.id, repo.select({ id: deliverables.taskId }).from(deliverables).where(deliverableFilter))
      : undefined,
  );
  const projectFilter = anyOf(
    among(projects.id, projectIds),
    requestedTask
      ? inArray(projects.id, repo.select({ id: tasks.projectId }).from(tasks).where(requestedTask))
      : undefined,
    deliverableFilter
      ? inArray(projects.id, repo.select({ id: deliverables.projectId }).from(deliverables).where(deliverableFilter))
      : undefined,
    linkIds.length > 0
      ? inArray(projects.id, repo.select({ id: shareLinks.projectId }).from(shareLinks).where(inArray(shareLinks.id, linkIds)))
      : undefined,
  );

  // 2. Deliverables, with their scoped share links and whether history points at them.
  const deliverableRows = deliverableFilter
    ? await repo
        .select({
          id: deliverables.id,
          projectId: deliverables.projectId,
          taskId: deliverables.taskId,
          folderName: deliverables.folderName,
          createdById: deliverables.createdById,
          status: deliverables.status,
          isArchived: deliverables.isArchived,
          deliveredAt: deliverables.deliveredAt,
          currentVersionId: deliverables.currentVersionId,
          requestId: reviewRequests.id,
          requestVersionId: reviewRequests.versionId,
          ledgerId: editorLedgerEntries.id,
          ...linkColumns,
        })
        .from(deliverables)
        .leftJoin(
          shareLinks,
          and(eq(shareLinks.deliverableId, deliverables.id), inArray(shareLinks.id, linkIds)),
        )
        .leftJoin(reviewRequests, eq(reviewRequests.deliverableId, deliverables.id))
        .leftJoin(editorLedgerEntries, eq(editorLedgerEntries.deliverableId, deliverables.id))
        .where(and(deliverableFilter, isNull(deliverables.deletedAt)))
    : [];

  // 3. Projects, with their needed tasks, the asked-for comments on those and the
  //    project- and folder-scoped links.
  const projectRows = projectFilter
    ? await repo
        .select({
          id: projects.id,
          clientId: projects.clientId,
          taskId: tasks.id,
          assigneeId: tasks.assigneeId,
          category: workflowStatuses.systemCategory,
          ...commentColumns,
          ...linkColumns,
        })
        .from(projects)
        .leftJoin(tasks, and(eq(tasks.projectId, projects.id), taskFilter ?? inArray(tasks.id, [])))
        .leftJoin(workflowStatuses, eq(workflowStatuses.id, tasks.statusId))
        .leftJoin(comments, and(eq(comments.taskId, tasks.id), inArray(comments.id, commentIds)))
        .leftJoin(
          shareLinks,
          and(
            eq(shareLinks.projectId, projects.id),
            isNull(shareLinks.deliverableId),
            inArray(shareLinks.id, linkIds),
          ),
        )
        // A deleted project is gone, with everything that is decided through it.
        .where(and(projectFilter, isNull(projects.deletedAt)))
    : [];

  // 4. Requested versions with their asked-for comments, plus the client-visible
  //    siblings that decide whether clients see the deliverable at all.
  const askedVersion = requestedVersion(versions.id);
  const siblingOf = neededDeliverable(versions.deliverableId);
  const versionFilter = anyOf(askedVersion, siblingOf ? and(siblingOf, eq(versions.isClientVisible, true)) : undefined);
  const versionRows = versionFilter
    ? await repo
        .select({
          id: versions.id,
          deliverableId: versions.deliverableId,
          uploadedBy: versions.uploadedBy,
          processingStatus: versions.processingStatus,
          reviewStatus: versions.reviewStatus,
          isClientVisible: versions.isClientVisible,
          clientDownloadEnabled: versions.clientDownloadEnabled,
          ...commentColumns,
        })
        .from(versions)
        .leftJoin(
          comments,
          and(
            eq(comments.versionId, versions.id),
            anyOf(among(comments.id, commentIds), among(comments.versionId, commentVersionIds)) ??
              inArray(comments.id, []),
          ),
        )
        .where(and(versionFilter, isNull(versions.deletedAt)))
    : [];

  // 5. Requests asked for by id, and the open request of each requested version.
  const openOn = anyOf(
    requestedVersion(reviewRequests.versionId),
    among(reviewRequests.scriptVersionId, scriptVersionIds),
    among(reviewRequests.storyboardVersionId, storyboardVersionIds),
    requestIds.length > 0
      ? inArray(
          reviewRequests.storyboardVersionId,
          repo.select({ id: reviewRequests.storyboardVersionId }).from(reviewRequests).where(inArray(reviewRequests.id, requestIds)),
        )
      : undefined,
    requestIds.length > 0
      ? inArray(
          reviewRequests.scriptVersionId,
          repo.select({ id: reviewRequests.scriptVersionId }).from(reviewRequests).where(inArray(reviewRequests.id, requestIds)),
        )
      : undefined,
  );
  const requestFilter = anyOf(
    among(reviewRequests.id, requestIds),
    openOn ? and(eq(reviewRequests.status, "open"), openOn) : undefined,
  );
  const requestRows = requestFilter
    ? await repo
        .select({
          id: reviewRequests.id,
          versionId: reviewRequests.versionId,
          scriptVersionId: reviewRequests.scriptVersionId,
          storyboardVersionId: reviewRequests.storyboardVersionId,
          stage: reviewRequests.stage,
          status: reviewRequests.status,
          requestedBy: reviewRequests.requestedBy,
          seatId: reviewRequestReviewers.id,
          seatUserId: reviewRequestReviewers.userId,
          seatGuestEmail: reviewRequestReviewers.guestEmail,
          seatState: reviewRequestReviewers.state,
        })
        .from(reviewRequests)
        .leftJoin(reviewRequestReviewers, eq(reviewRequestReviewers.requestId, reviewRequests.id))
        .where(requestFilter)
    : [];

  // 6. Containers asked for, and whether each leads to work of the actor's.
  const containerIds = unique(refs.containerIds);
  const containerRows =
    containerIds.length > 0
      ? await repo.containers.facts(containerIds, placedProjectCondition({ actor: current, memberProjectIds: grants.memberProjectIds }))
      : [];

  // 7. Raw folders and files asked for, and whether each is assigned to a person with only a task.
  const rawFolderFacts = new Map<string, RawFolderFacts>();
  const projectFileFacts = new Map<string, ProjectFileFacts>();
  const rawFolderIds = unique(refs.rawFolderIds);
  const projectFileIds = unique(refs.projectFileIds);
  if (rawFolderIds.length + projectFileIds.length > 0) {
    const rows = await repo.raw.facts({
      folderIds: rawFolderIds,
      fileIds: projectFileIds,
      assigned:
        current.kind === "member" && grants.memberProjectIds !== null
          ? assignedRaw(repo.workspaceId, current.userId)
          : undefined,
    });
    for (const { kind, id, projectId, ownerId, assigned } of rows) {
      if (kind === "folder") rawFolderFacts.set(id, { id, projectId, createdById: ownerId, assigned });
      else projectFileFacts.set(id, { id, projectId, uploadedBy: ownerId!, assigned });
    }
  }

  const now = Date.now();
  const linkFacts = new Map<string, ShareLinkFacts>();

  const projectFacts = new Map<string, ProjectFacts>();
  const taskFacts = new Map<string, TaskFacts>();
  const commentFacts = new Map<string, CommentFacts>();
  for (const row of projectRows) {
    projectFacts.set(row.id, { id: row.id, clientId: row.clientId });
    if (row.taskId !== null) {
      taskFacts.set(row.taskId, {
        id: row.taskId,
        projectId: row.id,
        assigneeId: row.assigneeId,
        category: row.category!,
      });
    }
    addComment(commentFacts, row, null);
    addLink(linkFacts, row, now);
  }

  const reviewRequestFacts = new Map<string, ReviewRequestFacts & { reviewers: ReviewerSeat[] }>();
  for (const row of requestRows) {
    let request = reviewRequestFacts.get(row.id);
    if (!request) {
      request = {
        id: row.id,
        versionId: row.versionId,
        scriptVersionId: row.scriptVersionId,
        storyboardVersionId: row.storyboardVersionId,
        stage: row.stage,
        status: row.status,
        requestedBy: row.requestedBy,
        reviewers: [],
      };
      reviewRequestFacts.set(row.id, request);
    }
    if (row.seatId !== null) {
      request.reviewers.push({
        id: row.seatId,
        userId: row.seatUserId,
        guestEmail: row.seatGuestEmail,
        state: row.seatState!,
      });
    }
  }

  const asked = new Set([
    ...versionIds,
    ...commentVersionIds,
    ...[...reviewRequestFacts.values()].filter((r) => requestIds.includes(r.id)).map((r) => r.versionId),
  ]);
  for (const row of versionRows) {
    if (row.commentId === null) continue;
    asked.add(row.id);
    addComment(commentFacts, row, row.id);
  }

  // Every request of each loaded deliverable is in `deliverableRows`.
  const reviewedVersions = new Set(deliverableRows.map((row) => row.requestVersionId));

  // Siblings stay out of `versions`: their requests were not loaded.
  const versionFacts = new Map<string, VersionFacts>();
  const clientVisible = new Set<string>();
  for (const row of versionRows) {
    if (row.isClientVisible && row.processingStatus !== "trashed") clientVisible.add(row.deliverableId);
    if (!asked.has(row.id)) continue;
    versionFacts.set(row.id, {
      id: row.id,
      deliverableId: row.deliverableId,
      uploadedBy: row.uploadedBy,
      processingStatus: row.processingStatus,
      reviewStatus: row.reviewStatus,
      isClientVisible: row.isClientVisible,
      clientDownloadEnabled: row.clientDownloadEnabled,
      hasHistory: reviewedVersions.has(row.id),
    });
  }

  const deliverableFacts = new Map<string, DeliverableFacts>();
  for (const row of deliverableRows) {
    deliverableFacts.set(row.id, {
      id: row.id,
      projectId: row.projectId,
      taskId: row.taskId,
      folderName: row.folderName,
      createdById: row.createdById,
      currentVersionId: row.currentVersionId,
      status: row.status,
      isArchived: row.isArchived,
      delivered: row.deliveredAt !== null,
      // The joins repeat rows, but each repeat of a deliverable agrees on this.
      hasHistory: row.requestId !== null || row.ledgerId !== null,
      hasLedgerEntries: row.ledgerId !== null,
      hasClientVisibleVersion: clientVisible.has(row.id),
    });
    addLink(linkFacts, row, now);
  }

  // 8. Scripts asked for, and those behind a request, a comment or a link that no video or task claimed.
  const script = await loadScripts(
    repo,
    {
      scriptIds: unique(refs.scriptIds),
      versionIds: unique([...scriptVersionIds, ...[...reviewRequestFacts.values()].map((r) => r.scriptVersionId)]),
      commentIds: commentIds.filter((id) => !commentFacts.has(id)),
      linkIds: linkIds.filter((id) => !linkFacts.has(id)),
      sharedWith: current.kind === "member" && grants.memberProjectIds !== null ? current.userId : null,
    },
    { projects: projectFacts, comments: commentFacts, links: linkFacts },
    now,
  );

  // 9. The same for boards.
  const board = await loadStoryboards(
    repo,
    {
      storyboardIds: unique(refs.storyboardIds),
      versionIds: unique([...storyboardVersionIds, ...[...reviewRequestFacts.values()].map((r) => r.storyboardVersionId)]),
      commentIds: commentIds.filter((id) => !commentFacts.has(id)),
      linkIds: linkIds.filter((id) => !linkFacts.has(id)),
    },
    { projects: projectFacts, comments: commentFacts, links: linkFacts },
    now,
  );

  // 10. Canvases: the publications asked for, and those above a comment or a link.
  const canvasPublications = await loadCanvases(
    repo,
    {
      publicationIds: unique(refs.canvasPublicationIds),
      commentIds: commentIds.filter((id) => !commentFacts.has(id)),
      linkIds: linkIds.filter((id) => !linkFacts.has(id)),
    },
    { projects: projectFacts, comments: commentFacts, links: linkFacts },
    now,
  );

  // 11. Chat: the channels asked for and those of the messages asked for, with their projects.
  const chat = await loadChat(repo, { channelIds: unique(refs.channelIds), messageIds: unique(refs.messageIds), userId }, projectFacts);

  const payoutFacts = new Map<string, PayoutRequestFacts>();
  for (const row of workspaceRows) {
    if (row.payoutId === null) continue;
    payoutFacts.set(row.payoutId, {
      id: row.payoutId,
      requesterId: row.payoutRequesterId!,
      status: row.payoutStatus!,
    });
  }

  const members = new Map<string, MemberFacts>();
  for (const row of workspaceRows) {
    if (row.memberId === null || !memberIds.includes(row.memberId)) continue;
    members.set(row.memberId, { id: row.memberId, role: row.memberRole! });
  }

  return {
    actor: current,
    workspace: {
      id: repo.workspaceId,
      status: workspace.status,
      requireInternalReview: REQUIRE_INTERNAL_REVIEW,
      ownerUserIds: unique(workspaceRows.filter((r) => r.memberRole === "agency_owner").map((r) => r.memberUserId)),
      currentEpoch,
    },
    ...grants,
    projects: projectFacts,
    tasks: taskFacts,
    deliverables: deliverableFacts,
    versions: versionFacts,
    scripts: script.scripts,
    scriptVersions: script.versions,
    storyboards: board.storyboards,
    storyboardVersions: board.versions,
    canvasPublications,
    channels: chat.channels,
    messages: chat.messages,
    reviewRequests: reviewRequestFacts,
    openRequestByVersion: new Map(
      [...reviewRequestFacts.values()].filter((r) => r.status === "open").map((r) => [(r.versionId ?? r.scriptVersionId ?? r.storyboardVersionId)!, r]),
    ),
    comments: commentFacts,
    shareLinks: linkFacts,
    payoutRequests: payoutFacts,
    members,
    containers: new Map(containerRows.map((row) => [row.id, row])),
    rawFolders: rawFolderFacts,
    projectFiles: projectFileFacts,
    deleted: await loadDeleted(repo, unique(refs.deletedIds)),
  };
}
