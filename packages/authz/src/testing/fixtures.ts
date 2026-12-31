/**
 * A small workspace for rule tests (not built into dist). Every test starts
 * from `world()` and changes only what it is about.
 *
 *   project p-1 (client c-1): Priya (PM) works workspace-wide; Ed (editor) and
 *   Sam (scriptwriter) are assigned. Ed is the assignee of task t-1, created
 *   deliverable d-1 and uploaded v-1. v-1 is ready, client-visible and has an
 *   open internal request r-1 that Ed requested, with Priya and Olga (owner)
 *   on it. Link l-1 shares d-1 with guests.
 *   Task t-2 in p-1 belongs to Tom (editor, no project assignment) with
 *   deliverable d-3 and version v-3 (draft, internal).
 *   project p-2: nobody but managers.
 *   Script s-1 in p-1 (visibility `project`) is Sam's. He published sv-1, which is
 *   client-visible and has an open internal request r-s1 with Priya and Olga on it.
 *   sv-0 is a snapshot of it. Link l-s shares s-1 with guests. Script s-2 is
 *   restricted, in no project, made by Priya and shared with Tom.
 */
import type {
  ClientActor,
  GuestActor,
  MemberActor,
  MemberRole,
  PlatformAdminActor,
  SystemActor,
} from "../actor.js";
import type {
  CommentFacts,
  ContainerFacts,
  DeletedFacts,
  ProjectFileFacts,
  RawFolderFacts,
  DeliverableFacts,
  MemberFacts,
  PayoutRequestFacts,
  PolicyContext,
  ProjectFacts,
  ReviewRequestFacts,
  ReviewerSeat,
  ScriptFacts,
  ScriptVersionFacts,
  StoryboardFacts,
  StoryboardVersionFacts,
  CanvasPublicationFacts,
  ChannelFacts,
  MessageFacts,
  ShareLinkFacts,
  TaskFacts,
  VersionFacts,
  WorkspaceFacts,
} from "../policy-context.js";

export const WS = "ws-1";
export const IDS = {
  owner: "u-olga",
  pm: "u-priya",
  editor: "u-ed",
  otherEditor: "u-tom",
  scriptwriter: "u-sam",
  client: "u-carla",
  guestEmail: "gina@client.example",
} as const;

export function member(role: MemberRole, userId: string, epoch = 0): MemberActor {
  return { kind: "member", userId, workspaceId: WS, role, epoch };
}
export const owner = (): MemberActor => member("agency_owner", IDS.owner);
export const pm = (): MemberActor => member("project_manager", IDS.pm);
export const editor = (): MemberActor => member("editor", IDS.editor);
export const otherEditor = (): MemberActor => member("editor", IDS.otherEditor);
export const scriptwriter = (): MemberActor => member("scriptwriter", IDS.scriptwriter);
export const client = (): ClientActor => ({
  kind: "client",
  userId: IDS.client,
  workspaceId: WS,
  clientId: "c-1",
  epoch: 0,
});
export const guest = (overrides: Partial<GuestActor> = {}): GuestActor => ({
  kind: "guest",
  guestId: "g-1",
  shareLinkId: "l-1",
  workspaceId: WS,
  email: IDS.guestEmail,
  emailVerified: true,
  ...overrides,
});
export const platformAdmin = (): PlatformAdminActor => ({ kind: "platform_admin", userId: "u-admin" });
export const system = (): SystemActor => ({
  kind: "system",
  service: "worker",
  workspaceId: WS,
  reason: "test",
});

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** Plain, mutable rows; `toContext` freezes them into a `PolicyContext`. */
export interface World {
  workspace: Mutable<WorkspaceFacts>;
  memberProjectIds: string[] | null;
  projects: Mutable<ProjectFacts>[];
  tasks: Mutable<TaskFacts>[];
  deliverables: Mutable<DeliverableFacts>[];
  versions: Mutable<VersionFacts>[];
  scripts: Mutable<ScriptFacts>[];
  scriptVersions: Mutable<ScriptVersionFacts>[];
  storyboards: Mutable<StoryboardFacts>[];
  storyboardVersions: Mutable<StoryboardVersionFacts>[];
  canvasPublications: Mutable<CanvasPublicationFacts>[];
  channels: Mutable<ChannelFacts>[];
  messages: Mutable<MessageFacts>[];
  requests: (Mutable<Omit<ReviewRequestFacts, "reviewers">> & { reviewers: Mutable<ReviewerSeat>[] })[];
  comments: Mutable<CommentFacts>[];
  shareLinks: Mutable<ShareLinkFacts>[];
  payouts: Mutable<PayoutRequestFacts>[];
  members: Mutable<MemberFacts>[];
  containers: Mutable<ContainerFacts>[];
  rawFolders: Mutable<RawFolderFacts>[];
  projectFiles: Mutable<ProjectFileFacts>[];
  deleted: Mutable<DeletedFacts & { id: string }>[];
}

export function world(): World {
  return {
    workspace: {
      id: WS,
      status: "active",
      requireInternalReview: true,
      ownerUserIds: [IDS.owner],
      currentEpoch: 0,
    },
    memberProjectIds: ["p-1"],
    projects: [
      { id: "p-1", clientId: "c-1" },
      { id: "p-2", clientId: "c-2" },
    ],
    tasks: [
      { id: "t-1", projectId: "p-1", assigneeId: IDS.editor, category: "in_review" },
      { id: "t-2", projectId: "p-1", assigneeId: IDS.otherEditor, category: "in_progress" },
    ],
    deliverables: [
      {
        id: "d-1",
        projectId: "p-1",
        taskId: "t-1",
        folderName: null,
        createdById: IDS.editor,
        status: "in_review",
        isArchived: false,
        delivered: false,
        hasHistory: true,
        currentVersionId: null,
        hasClientVisibleVersion: true,
      },
      {
        id: "d-3",
        projectId: "p-1",
        taskId: "t-2",
        folderName: null,
        createdById: IDS.otherEditor,
        status: "draft",
        isArchived: false,
        delivered: false,
        hasHistory: false,
        currentVersionId: null,
        hasClientVisibleVersion: false,
      },
      {
        id: "d-2",
        projectId: "p-2",
        taskId: null,
        folderName: null,
        createdById: IDS.pm,
        status: "draft",
        isArchived: false,
        delivered: false,
        hasHistory: false,
        currentVersionId: null,
        hasClientVisibleVersion: false,
      },
    ],
    versions: [
      {
        id: "v-1",
        deliverableId: "d-1",
        uploadedBy: IDS.editor,
        processingStatus: "ready",
        reviewStatus: "in_review",
        isClientVisible: true,
        clientDownloadEnabled: false,
        hasHistory: true,
      },
      {
        id: "v-3",
        deliverableId: "d-3",
        uploadedBy: IDS.otherEditor,
        processingStatus: "ready",
        reviewStatus: "draft",
        isClientVisible: false,
        clientDownloadEnabled: false,
        hasHistory: false,
      },
      {
        id: "v-2",
        deliverableId: "d-2",
        uploadedBy: IDS.pm,
        processingStatus: "ready",
        reviewStatus: "draft",
        isClientVisible: false,
        clientDownloadEnabled: false,
        hasHistory: false,
      },
    ],
    scripts: [
      { id: "s-1", projectId: "p-1", visibility: "project", createdById: IDS.scriptwriter, isMember: false, isArchived: false, hasHistory: true },
      // `isMember` is the actor's: `ctxFor` sets it for Tom.
      { id: "s-2", projectId: null, visibility: "restricted", createdById: IDS.pm, isMember: false, isArchived: false, hasHistory: false },
    ],
    storyboards: [{ id: "b-1", projectId: "p-1", createdById: IDS.editor, isArchived: false, hasHistory: true }],
    storyboardVersions: [
      { id: "bv-1", storyboardId: "b-1", publishedById: IDS.editor, reviewStatus: "in_review", isClientVisible: true, clientDownloadEnabled: false },
    ],
    canvasPublications: [{ id: "cp-1", projectId: "p-1", isCurrent: true, clientId: "c-1" }],
    channels: [{ id: "ch-1", kind: "project", projectId: "p-1", clientId: null, isArchived: false, projectArchived: false, isMember: false }],
    messages: [{ id: "msg-1", channelId: "ch-1", authorUserId: IDS.editor, deleted: false }],
    scriptVersions: [
      {
        id: "sv-1",
        scriptId: "s-1",
        publishedById: IDS.scriptwriter,
        published: true,
        reviewStatus: "in_review",
        isClientVisible: true,
        clientDownloadEnabled: false,
      },
      {
        id: "sv-0",
        scriptId: "s-1",
        publishedById: IDS.scriptwriter,
        published: false,
        reviewStatus: "draft",
        isClientVisible: false,
        clientDownloadEnabled: false,
      },
    ],
    requests: [
      {
        id: "r-1",
        versionId: "v-1",
        stage: "internal",
        status: "open",
        requestedBy: IDS.editor,
        reviewers: [
          { id: "s-pm", userId: IDS.pm, guestEmail: null, state: "pending" },
          { id: "s-owner", userId: IDS.owner, guestEmail: null, state: "pending" },
        ],
      },
      {
        id: "r-s1",
        versionId: null,
        scriptVersionId: "sv-1",
        stage: "internal",
        status: "open",
        requestedBy: IDS.scriptwriter,
        reviewers: [
          { id: "ss-pm", userId: IDS.pm, guestEmail: null, state: "pending" },
          { id: "ss-owner", userId: IDS.owner, guestEmail: null, state: "pending" },
        ],
      },
      {
        id: "r-b1",
        versionId: null,
        storyboardVersionId: "bv-1",
        stage: "internal",
        status: "open",
        requestedBy: IDS.editor,
        reviewers: [
          { id: "sb-pm", userId: IDS.pm, guestEmail: null, state: "pending" },
          { id: "sb-owner", userId: IDS.owner, guestEmail: null, state: "pending" },
        ],
      },
    ],
    comments: [
      { id: "c-internal", versionId: "v-1", audience: "internal", authorUserId: IDS.pm, guestIdentityId: null, deleted: false },
      { id: "c-client", versionId: "v-1", audience: "client", authorUserId: IDS.client, guestIdentityId: null, deleted: false },
      { id: "cs-draft", versionId: null, scriptId: "s-1", scriptVersionId: null, audience: "internal", authorUserId: IDS.scriptwriter, guestIdentityId: null, deleted: false },
      { id: "cs-client", versionId: null, scriptId: "s-1", scriptVersionId: "sv-1", audience: "client", authorUserId: IDS.client, guestIdentityId: null, deleted: false },
    ],
    shareLinks: [
      {
        id: "l-1",
        scopeType: "deliverable",
        deliverableId: "d-1",
        projectId: "p-1",
        folderName: null,
        mode: "review",
        canComment: true,
        canApprove: true,
        canDownload: true,
        status: "active",
      },
      {
        id: "l-s",
        scopeType: "script",
        deliverableId: null,
        projectId: null,
        folderName: null,
        scriptId: "s-1",
        mode: "review",
        canComment: true,
        canApprove: true,
        canDownload: true,
        status: "active",
      },
    ],
    payouts: [{ id: "po-1", requesterId: IDS.editor, status: "pending" }],
    members: [{ id: "m-ed", role: "editor" }],
    containers: [{ id: "pc-1", clientId: "c-1", leadsToWork: true }],
    rawFolders: [{ id: "rf-1", projectId: "p-1", createdById: IDS.pm, assigned: true }],
    projectFiles: [{ id: "pf-1", projectId: "p-1", uploadedBy: IDS.pm, assigned: true }],
    deleted: [{ id: "deliverable:d-gone", kind: "deliverable", projectId: "p-1", taskId: null, deletedById: IDS.editor }],
  };
}

export function toContext(actor: PolicyContext["actor"], w: World = world()): PolicyContext {
  const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((row) => [row.id, row]));
  const requests = w.requests.map((r) => ({ ...r, reviewers: r.reviewers.map((s) => ({ ...s })) }));
  // As the loader does: editors and scriptwriters get the tasks assigned to them.
  const taskScoped =
    actor.kind === "member" && (actor.role === "editor" || actor.role === "scriptwriter");
  const assigned = taskScoped ? w.tasks.filter((t) => t.assigneeId === actor.userId) : [];
  return {
    actor,
    workspace: { ...w.workspace },
    memberProjectIds: w.memberProjectIds === null ? null : new Set(w.memberProjectIds),
    assignedTaskIds: new Set(assigned.map((t) => t.id)),
    taskProjectIds: new Set(assigned.map((t) => t.projectId)),
    projects: byId(w.projects),
    tasks: byId(w.tasks),
    deliverables: byId(w.deliverables),
    versions: byId(w.versions),
    scripts: byId(w.scripts),
    scriptVersions: byId(w.scriptVersions),
    storyboards: byId(w.storyboards),
    storyboardVersions: byId(w.storyboardVersions),
    canvasPublications: byId(w.canvasPublications),
    channels: byId(w.channels),
    messages: byId(w.messages),
    reviewRequests: byId(requests),
    openRequestByVersion: new Map(
      requests.filter((r) => r.status === "open").map((r) => [(r.versionId ?? r.scriptVersionId ?? r.storyboardVersionId)!, r]),
    ),
    comments: byId(w.comments),
    shareLinks: byId(w.shareLinks),
    payoutRequests: byId(w.payouts),
    members: byId(w.members),
    containers: byId(w.containers),
    rawFolders: byId(w.rawFolders),
    projectFiles: byId(w.projectFiles),
    deleted: byId(w.deleted),
  };
}

/** The context an actor gets in the default world, with an optional edit. */
export function ctxFor(actor: PolicyContext["actor"], edit?: (w: World) => void): PolicyContext {
  const w = world();
  // The loader fills memberProjectIds per actor: managers are workspace-wide,
  // Tom (other editor) is assigned nowhere, clients see their grants.
  if (actor.kind === "member" && (actor.role === "agency_owner" || actor.role === "project_manager")) {
    w.memberProjectIds = null;
  }
  if (actor.kind === "member" && actor.userId === IDS.otherEditor) {
    w.memberProjectIds = [];
    w.scripts[1]!.isMember = true;
  }
  edit?.(w);
  return toContext(actor, w);
}

export const version = (id = "v-1") => ({ kind: "version", id }) as const;
export const deliverable = (id = "d-1") => ({ kind: "deliverable", id }) as const;
export const project = (id = "p-1") => ({ kind: "project", id }) as const;
export const task = (id = "t-1") => ({ kind: "task", id }) as const;
export const script = (id = "s-1") => ({ kind: "script", id }) as const;
export const scriptVersion = (id = "sv-1") => ({ kind: "script_version", id }) as const;
export const comment = (id: string) => ({ kind: "comment", id }) as const;
export const request = (id = "r-1") => ({ kind: "review_request", id }) as const;
export const shareLink = (id = "l-1") => ({ kind: "share_link", id }) as const;
export const payout = (id = "po-1") => ({ kind: "payout_request", id }) as const;
export const memberRef = (id = "m-ed") => ({ kind: "member", id }) as const;

export function openRequest(w: World): World["requests"][number] {
  const found = w.requests.find((r) => r.id === "r-1");
  if (!found) throw new Error("fixture: r-1 missing");
  return found;
}
