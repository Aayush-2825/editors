/**
 * Response shapes (§5.9). The client and guest types are declared on their own,
 * never derived from the staff ones, so an internal field cannot reach them by
 * being added to a staff view. No type here has a staff email, a rate, a
 * storage key or workload.
 */
import type { ReviewRequestStatus } from "@repo/domain";
import type {
  ApprovalRuleValue,
  CommentAudience,
  ProcessingStatus,
  ProjectStatus,
  ReviewerState,
  ReviewStageValue,
  ReviewStatus,
} from "@repo/shared";
import type { Perm, ResourceAction } from "../../actions.js";

/** Name and role, never email (D1). */
export interface PersonView {
  name: string;
  role: string | null;
}

export interface ReviewerView {
  kind: "user" | "guest";
  /** For a guest seat: the email in staff views, null in client and guest views. */
  name: string | null;
  role: string | null;
  state: ReviewerState;
}

export type AuthorKind = "member" | "client" | "guest";

/** A deleted comment keeps only its author's kind (Invariant 7). */
export interface AuthorView {
  kind: AuthorKind;
  name: string | null;
  role: string | null;
}

export interface AnnotationView {
  id: string;
  frame: number;
  aspectRatio: string;
  elements: unknown[];
}

/* Staff */

export interface StaffProjectView {
  id: string;
  clientId: string | null;
  name: string;
  description: string | null;
  status: ProjectStatus;
  dueAt: string | null;
  _perm: Perm<ResourceAction<"project">>;
}

export interface StaffDeliverableView {
  id: string;
  projectId: string;
  taskId: string | null;
  name: string;
  folderName: string | null;
  status: ReviewStatus;
  isArchived: boolean;
  deliveredAt: string | null;
  createdAt: string;
  updatedAt: string;
  versionCount: number;
  currentVersion: { id: string; versionNumber: number; reviewStatus: ReviewStatus } | null;
  _perm: Perm<ResourceAction<"deliverable">>;
}

export interface StaffReviewRequestView {
  id: string;
  versionId: string;
  stage: ReviewStageValue;
  status: ReviewRequestStatus;
  rule: ApprovalRuleValue;
  isFinal: boolean;
  message: string | null;
  dueAt: string | null;
  requestedBy: PersonView | null;
  reviewers: ReviewerView[];
  _perm: Perm<ResourceAction<"review_request">>;
}

export interface StaffVersionView {
  id: string;
  deliverableId: string;
  versionNumber: number;
  processingStatus: ProcessingStatus;
  reviewStatus: ReviewStatus;
  isClientVisible: boolean;
  clientDownloadEnabled: boolean;
  sizeBytes: number;
  transcodeError: string | null;
  durationFrames: number | null;
  fpsNum: number | null;
  fpsDen: number | null;
  width: number | null;
  height: number | null;
  createdAt: string;
  uploadedBy: PersonView | null;
  openRequest: Omit<StaffReviewRequestView, "_perm"> | null;
  _perm: Perm<ResourceAction<"version">>;
}

export interface StaffCommentView {
  id: string;
  /** Only on the team's thread about a client's note: which note. */
  aboutCommentId?: string;
  /** Null for a comment on a task. */
  versionId: string | null;
  parentId: string | null;
  audience: CommentAudience;
  frame: number | null;
  frameEnd: number | null;
  body: Record<string, unknown> | null;
  plainText: string | null;
  annotations: AnnotationView[];
  author: AuthorView;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  deleted: boolean;
  replyCount: number;
  /** Who it names; left out when it names nobody. */
  mentions?: { userId: string; name: string }[];
  _perm: Perm<ResourceAction<"comment">>;
}

/* Client */

/**
 * The review status shown outside the studio. Anything the internal stage does
 * reads as `in_preparation`.
 */
export type ClientReviewStatus =
  | "in_preparation"
  | "awaiting_review"
  | "changes_requested"
  | "approved"
  | "delivered";

export interface ClientProjectView {
  id: string;
  name: string;
  status: ProjectStatus;
  dueAt: string | null;
  _perm: Perm<ResourceAction<"project">>;
}

export interface ClientDeliverableView {
  id: string;
  projectId: string;
  name: string;
  folderName: string | null;
  /** Of the newest ready version the client may see, never of an internal one. */
  status: ClientReviewStatus | null;
  deliveredAt: string | null;
  versionCount: number;
  currentVersion: { id: string; versionNumber: number; reviewStatus: ClientReviewStatus } | null;
  _perm: Perm<ResourceAction<"deliverable">>;
}

export interface ClientReviewRequestView {
  id: string;
  versionId: string;
  stage: "client";
  status: ReviewRequestStatus;
  message: string | null;
  dueAt: string | null;
  requestedBy: PersonView | null;
  /** No seats and no decisions: who else was asked, and what they said, stays inside (Invariant 12). */
  _perm: Perm<ResourceAction<"review_request">>;
}

export interface ClientVersionView {
  id: string;
  deliverableId: string;
  versionNumber: number;
  processingStatus: ProcessingStatus;
  reviewStatus: ClientReviewStatus;
  durationFrames: number | null;
  fpsNum: number | null;
  fpsDen: number | null;
  width: number | null;
  height: number | null;
  createdAt: string;
  /** A short-lived signed URL, never a storage key (§9.4). */
  posterUrl: string | null;
  openRequest: Omit<ClientReviewRequestView, "_perm"> | null;
  _perm: Perm<ResourceAction<"version">>;
}

export interface ClientCommentView {
  /** Names only, and left out when the comment names nobody. */
  mentions?: { name: string }[];
  id: string;
  versionId: string;
  parentId: string | null;
  frame: number | null;
  frameEnd: number | null;
  body: Record<string, unknown> | null;
  plainText: string | null;
  annotations: AnnotationView[];
  author: AuthorView;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  deleted: boolean;
  /** Replies the client can see. */
  replyCount: number;
  _perm: Perm<ResourceAction<"comment">>;
}

/** A version of a script: its name and state. The document is cut to the reader before it is sent (`outsideScriptBlocks`). */
export interface ClientScriptVersionView {
  id: string;
  title: string;
  projectId: string | null;
  versionNumber: number;
  reviewStatus: ClientReviewStatus;
  publishedAt: string;
  openRequest: Omit<ClientReviewRequestView, "_perm"> | null;
  _perm: Perm<ResourceAction<"script_version">>;
}

export interface ClientScriptCommentView extends Omit<ClientCommentView, "versionId" | "frame" | "frameEnd" | "annotations"> {
  /** Null too when the block is not in the document the reader gets. */
  blockId: string | null;
}

/** A published version of a board. */
export interface ClientStoryboardVersionView {
  id: string;
  title: string;
  aspectRatio: string;
  projectId: string;
  versionNumber: number;
  reviewStatus: ClientReviewStatus;
  downloadEnabled: boolean;
  publishedAt: string;
  openRequest: Omit<ClientReviewRequestView, "_perm"> | null;
  _perm: Perm<ResourceAction<"storyboard_version">>;
}

export interface FrameImageView {
  width: number | null;
  height: number | null;
  displayUrl: string | null;
  thumbUrl: string | null;
}

export interface ClientStoryboardFrameView {
  id: string;
  shotNumber: string;
  caption: string;
  durationMs: number | null;
  image: FrameImageView | null;
}

export interface ClientStoryboardCommentView extends Omit<ClientCommentView, "versionId" | "frame" | "frameEnd" | "annotations"> {
  frameId: string | null;
}

/* Guest: what a client sees, and less of the project. */

export interface GuestProjectView {
  id: string;
  name: string;
  _perm: Perm<ResourceAction<"project">>;
}

export type GuestDeliverableView = ClientDeliverableView;
export type GuestReviewRequestView = ClientReviewRequestView;
export type GuestVersionView = ClientVersionView;
export type GuestCommentView = ClientCommentView;
export type GuestScriptVersionView = ClientScriptVersionView;
export type GuestScriptCommentView = ClientScriptCommentView;
export type GuestStoryboardVersionView = ClientStoryboardVersionView;
export type GuestStoryboardFrameView = ClientStoryboardFrameView;
export type GuestStoryboardCommentView = ClientStoryboardCommentView;
