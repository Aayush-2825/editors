import type {
  ProcessingStatus,
  ReviewStatus,
  ReviewStageValue,
  ReviewerState,
  ScriptVisibility,
  ShareLinkMode,
  ShareLinkScopeType,
  WorkspaceRole,
  WorkspaceStatus,
  CommentAudience,
  ChannelKind,
} from "@repo/shared";
import type { PayoutRequestState, ReviewRequestStatus, TaskCategory } from "@repo/domain";
import type { Actor } from "./actor.js";

/**
 * Everything `authorize` reads (§5.4). `loadPolicyContext` (A5.2) fills it with
 * a fixed number of queries; `authorize` and `allowedActions` only read it, so
 * a list page decides every row from one load.
 *
 * Rows a caller asked about but that are missing here are `not_found`.
 * Soft-deleted rows are left out by the loader.
 */
export interface PolicyContext {
  readonly actor: Actor;
  readonly workspace: WorkspaceFacts;
  /**
   * Projects the actor belongs to. `null` for owners and project managers
   * (workspace-wide). Editors and scriptwriters: projects with a
   * `project_member_assignments` row for them (any folder). Clients: their
   * `client_project_access` grants. Guests: unused (the link is the scope).
   */
  readonly memberProjectIds: ReadonlySet<string> | null;
  /**
   * Task-scoped access (editors and scriptwriters): ids of the tasks assigned
   * to the actor. Without project membership, they see those tasks and the
   * deliverables under them, and act only there. Empty for everyone else.
   */
  readonly assignedTaskIds: ReadonlySet<string>;
  /** Projects of `assignedTaskIds`: viewable (the project itself only) through the task. */
  readonly taskProjectIds: ReadonlySet<string>;
  readonly projects: ReadonlyMap<string, ProjectFacts>;
  readonly tasks: ReadonlyMap<string, TaskFacts>;
  readonly deliverables: ReadonlyMap<string, DeliverableFacts>;
  readonly versions: ReadonlyMap<string, VersionFacts>;
  /** Live scripts asked about, or above something asked about. */
  readonly scripts: ReadonlyMap<string, ScriptFacts>;
  readonly scriptVersions: ReadonlyMap<string, ScriptVersionFacts>;
  /** Boards asked about, or above something asked about. */
  readonly storyboards: ReadonlyMap<string, StoryboardFacts>;
  readonly storyboardVersions: ReadonlyMap<string, StoryboardVersionFacts>;
  /** Publications of canvases asked about, or above something asked about. */
  readonly canvasPublications: ReadonlyMap<string, CanvasPublicationFacts>;
  /** Channels asked about, or holding a message asked about. */
  readonly channels: ReadonlyMap<string, ChannelFacts>;
  readonly messages: ReadonlyMap<string, MessageFacts>;
  /** Every loaded review request, open or closed, by id. */
  readonly reviewRequests: ReadonlyMap<string, ReviewRequestFacts>;
  /**
   * The open request of a version, by the id of the video, script or storyboard version
   * (at most one, the `rr_one_open_per_*` indexes).
   */
  readonly openRequestByVersion: ReadonlyMap<string, ReviewRequestFacts>;
  readonly comments: ReadonlyMap<string, CommentFacts>;
  readonly shareLinks: ReadonlyMap<string, ShareLinkFacts>;
  readonly payoutRequests: ReadonlyMap<string, PayoutRequestFacts>;
  /** Members asked about, by `workspace_members.id`. */
  readonly members: ReadonlyMap<string, MemberFacts>;
  /** Live folders of Tree A asked about. */
  readonly containers: ReadonlyMap<string, ContainerFacts>;
  /** Live folders and files of Tree B asked about. */
  readonly rawFolders: ReadonlyMap<string, RawFolderFacts>;
  readonly projectFiles: ReadonlyMap<string, ProjectFileFacts>;
  /** Soft-deleted items asked about, by `<kind>:<id>`: what `restore` is decided on. */
  readonly deleted: ReadonlyMap<string, DeletedFacts>;
}

export const DELETED_KINDS = ["deliverable", "version", "project_file", "raw_folder", "project_container", "project"] as const;
export type DeletedKind = (typeof DELETED_KINDS)[number];

export interface DeletedFacts {
  readonly kind: DeletedKind;
  /** Null for a container, which belongs to no project. */
  readonly projectId: string | null;
  /** The task of the video, or of the version's video. */
  readonly taskId: string | null;
  readonly deletedById: string | null;
}

export interface WorkspaceFacts {
  readonly id: string;
  readonly status: WorkspaceStatus;
  /** D2 toggle: a client-stage request needs a completed internal one first. */
  readonly requireInternalReview: boolean;
  /** Current owners, for D13 self-settlement. */
  readonly ownerUserIds: readonly string[];
  /**
   * The actor's current `permission_epoch` as stored now. When it differs from
   * `actor.epoch` the context is stale and must be reloaded (§5.8).
   */
  readonly currentEpoch: number | null;
}

export interface ProjectFacts {
  readonly id: string;
  /** The client the project belongs to; a client actor must match it. */
  readonly clientId: string | null;
}

export interface TaskFacts {
  readonly id: string;
  readonly projectId: string;
  readonly assigneeId: string | null;
  readonly category: TaskCategory;
}

export interface DeliverableFacts {
  readonly id: string;
  readonly projectId: string;
  readonly taskId: string | null;
  readonly folderName: string | null;
  readonly createdById: string | null;
  readonly status: ReviewStatus;
  readonly isArchived: boolean;
  readonly delivered: boolean;
  /**
   * A review request or ledger row points at it. Those are kept for good (the
   * FKs are NO ACTION), so it can be archived but not deleted.
   */
  readonly hasHistory: boolean;
  /**
   * A ledger row points at it (part of `hasHistory`). Deleting it is refused
   * with `409 LEDGER_ENTRIES_EXIST` rather than a plain `state` denial (A8).
   * Absent means no.
   */
  readonly hasLedgerEntries?: boolean;
  /** `deliverables.current_version_id`. */
  readonly currentVersionId: string | null;
  /** At least one live version is client-visible: clients and guests may see the deliverable, unless archived. */
  readonly hasClientVisibleVersion: boolean;
}

export interface VersionFacts {
  readonly id: string;
  readonly deliverableId: string;
  readonly uploadedBy: string;
  readonly processingStatus: ProcessingStatus;
  readonly reviewStatus: ReviewStatus;
  readonly isClientVisible: boolean;
  readonly clientDownloadEnabled: boolean;
  /** A review request points at it: it is kept, not deleted. */
  readonly hasHistory: boolean;
}

export interface ScriptFacts {
  readonly id: string;
  /** Null for a script of the workspace: no client has it, and it cannot be reviewed. */
  readonly projectId: string | null;
  readonly visibility: ScriptVisibility;
  readonly createdById: string | null;
  /** Shared with the actor by name (`script_members`). Not asked for managers, who see every script. */
  readonly isMember: boolean;
  readonly isArchived: boolean;
  /** A review request points at one of its versions: it is kept, not deleted. */
  readonly hasHistory: boolean;
}

export interface ScriptVersionFacts {
  readonly id: string;
  readonly scriptId: string;
  /** Who published it, and so never decides on it. Null once their account is gone. */
  readonly publishedById: string | null;
  /** Published by someone, with its content fixed; else a snapshot (before a restore, or older than 0027). */
  readonly published: boolean;
  readonly reviewStatus: ReviewStatus;
  readonly isClientVisible: boolean;
  readonly clientDownloadEnabled: boolean;
}

export interface StoryboardFacts {
  readonly id: string;
  readonly projectId: string;
  readonly createdById: string | null;
  readonly isArchived: boolean;
  /** A review request points at one of its versions: it is kept, not deleted. */
  readonly hasHistory: boolean;
}

export interface StoryboardVersionFacts {
  readonly id: string;
  readonly storyboardId: string;
  /** Who published it, and so never decides on it. */
  readonly publishedById: string;
  readonly reviewStatus: ReviewStatus;
  readonly isClientVisible: boolean;
  readonly clientDownloadEnabled: boolean;
}

export interface CanvasPublicationFacts {
  readonly id: string;
  readonly projectId: string;
  /** The one the canvas shows now: neither replaced nor withdrawn. */
  readonly isCurrent: boolean;
  /** The company it was published for. */
  readonly clientId: string | null;
}

export interface ChannelFacts {
  readonly id: string;
  readonly kind: ChannelKind;
  /** Set for project and client channels; a channel of a deleted project is not loaded. */
  readonly projectId: string | null;
  /** The company a client channel was made for. */
  readonly clientId: string | null;
  readonly isArchived: boolean;
  /** Its history is read; nothing is added. */
  readonly projectArchived: boolean;
  /** The actor is a member row of it: what a direct message goes by. */
  readonly isMember: boolean;
}

export interface MessageFacts {
  readonly id: string;
  readonly channelId: string;
  readonly authorUserId: string;
  /** Tombstone (Invariant 7). */
  readonly deleted: boolean;
}

export interface ReviewerSeat {
  readonly id: string;
  /** A member or client user; null for a guest seat. */
  readonly userId: string | null;
  /** Lowercase guest email; null for a user seat. */
  readonly guestEmail: string | null;
  readonly state: ReviewerState;
}

export interface ReviewRequestFacts {
  readonly id: string;
  /** What it is about: a video version, or else a published version of a script or of a board. */
  readonly versionId: string | null;
  readonly scriptVersionId?: string | null;
  readonly storyboardVersionId?: string | null;
  readonly stage: ReviewStageValue;
  readonly status: ReviewRequestStatus;
  readonly requestedBy: string;
  readonly reviewers: readonly ReviewerSeat[];
}

export interface CommentFacts {
  readonly id: string;
  /** What it is about: a version, a task, or a script or board (a version of it, or its live draft). On a task or a draft it is the team's own. */
  readonly versionId: string | null;
  readonly taskId?: string | null;
  readonly scriptId?: string | null;
  readonly scriptVersionId?: string | null;
  readonly storyboardId?: string | null;
  readonly storyboardVersionId?: string | null;
  /** For a comment on a canvas: its project, and the publication it is about, if any. */
  readonly canvasProjectId?: string | null;
  readonly canvasPublicationId?: string | null;
  readonly audience: CommentAudience;
  /** The company its project was of when it was written; null for the team's own subjects, or none. */
  readonly clientId?: string | null;
  readonly authorUserId: string | null;
  readonly guestIdentityId: string | null;
  /** Tombstone (Invariant 7): readable as a placeholder, never changed. */
  readonly deleted: boolean;
}

export interface ShareLinkFacts {
  readonly id: string;
  readonly scopeType: ShareLinkScopeType | "script" | "storyboard" | "canvas";
  readonly deliverableId: string | null;
  readonly projectId: string | null;
  readonly folderName: string | null;
  /** Set for the scope `script`, which names nothing else. */
  readonly scriptId?: string | null;
  /** Set for the scope `storyboard`, which names nothing else. */
  readonly storyboardId?: string | null;
  /** For the scope `canvas`: the project of the canvas, and the videos and versions of its current publication. */
  readonly canvasProjectId?: string | null;
  readonly canvasItems?: ReadonlySet<string>;
  readonly mode: ShareLinkMode;
  readonly canComment: boolean;
  readonly canApprove: boolean;
  readonly canDownload: boolean;
  /** `expired` is derived from `expires_at` by the loader. */
  readonly status: "active" | "revoked" | "expired";
}

export interface PayoutRequestFacts {
  readonly id: string;
  /** The editor who asked to be paid. */
  readonly requesterId: string;
  readonly status: PayoutRequestState;
}

export interface MemberFacts {
  readonly id: string;
  readonly role: WorkspaceRole;
}

export interface ContainerFacts {
  readonly id: string;
  /** Null under the staff-only "No client" root. */
  readonly clientId: string | null;
  /**
   * Below it lies a project that gives the actor a place in the tree
   * (`placedProjectCondition`). Not asked for managers, who see every container.
   */
  readonly leadsToWork: boolean;
}

export interface RawFolderFacts {
  readonly id: string;
  readonly projectId: string;
  readonly createdById: string | null;
  /**
   * Assigned to the actor, or below a folder that is (FH §8). Counts only while
   * the project is theirs through a task; not asked for people of the project.
   */
  readonly assigned: boolean;
}

/** Its task is not a fact here: `project_files.task_id` grants nothing (FH §9). */
export interface ProjectFileFacts {
  readonly id: string;
  readonly projectId: string;
  readonly uploadedBy: string;
  readonly assigned: boolean;
}

/** True when the actor's epoch is older than the stored one (§5.8): reload before deciding. */
export function isPolicyContextStale(ctx: PolicyContext): boolean {
  const { actor } = ctx;
  if (actor.kind !== "member" && actor.kind !== "client") return false;
  return ctx.workspace.currentEpoch !== null && ctx.workspace.currentEpoch !== actor.epoch;
}
