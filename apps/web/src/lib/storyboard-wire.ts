/** What the storyboard routes answer (STORYBOARDS-PLAN §5). Staff and outside shapes are separate. */
import type { AnyReviewRequestView, CommentVisibility, ReviewStatus, StaffReviewDecisionView, StoryboardAspectRatio, StoryboardExportStatus, StoryboardImageStatus } from "@repo/shared";
import type { ClientReviewStatus, OpenReviewRequest, Perm } from "./api-client";

export interface BoardRow {
  id: string;
  projectId: string;
  deliverableId: string | null;
  title: string;
  status: ReviewStatus;
  currentVersionId: string | null;
  aspectRatio: StoryboardAspectRatio;
  archivedAt: string | null;
  rowVersion: number;
  updatedAt: string;
}
export type Board = BoardRow & { _perm: Perm };

export interface FrameImage {
  id?: string;
  status?: StoryboardImageStatus;
  width: number | null;
  height: number | null;
  displayUrl: string | null;
  thumbUrl: string | null;
}

export interface Frame {
  id: string;
  shotNumber: string;
  caption: string;
  notes: string;
  durationMs: number | null;
  imageId: string | null;
  scriptId: string | null;
  scriptBlockId: string | null;
  taskId: string | null;
  deliverableId: string | null;
  rowVersion: number;
  image: FrameImage | null;
}

export interface BoardVersionRow {
  id: string;
  storyboardId: string;
  versionNumber: number;
  title: string;
  aspectRatio: StoryboardAspectRatio;
  label: string;
  reviewStatus: ReviewStatus;
  isClientVisible: boolean;
  clientDownloadEnabled: boolean;
  rowVersion: number;
  createdAt: string;
  _perm: Perm;
}

export type BoardVersionDetail = BoardVersionRow & {
  openRequest: (AnyReviewRequestView & OpenReviewRequest) | null;
  decisions: StaffReviewDecisionView[];
};

/** A published frame as the team reads it: no notes, the links as they were. */
export type VersionFrame = Pick<Frame, "id" | "shotNumber" | "caption" | "durationMs" | "scriptId" | "scriptBlockId" | "taskId" | "deliverableId" | "image">;

export interface BoardNote {
  id: string;
  frameId: string | null;
  parentId: string | null;
  authorDisplayName: string;
  body: string;
  visibility: CommentVisibility;
  resolvedAt: string | null;
  createdAt: string;
  _perm?: Perm;
}

export interface OutsideFrame {
  id: string;
  shotNumber: string;
  caption: string;
  durationMs: number | null;
  image: FrameImage | null;
}

export interface OutsideBoardVersion {
  id: string;
  title: string;
  aspectRatio: StoryboardAspectRatio;
  projectId: string;
  versionNumber: number;
  reviewStatus: ClientReviewStatus;
  downloadEnabled: boolean;
  publishedAt: string;
  openRequest: { id: string; message: string | null } | null;
  _perm: Perm;
  frames: OutsideFrame[];
}

export interface OutsideBoardComment {
  id: string;
  parentId: string | null;
  plainText: string | null;
  author: { name: string | null };
  frameId: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface PortalBoardRow {
  /** Of the newest version shown, which is what opens. */
  id: string;
  title: string;
  project: { id: string; name: string } | null;
  versionNumber: number;
  reviewStatus: ClientReviewStatus;
}

export interface BoardExport {
  id: string;
  status: StoryboardExportStatus;
  url: string | null;
}
