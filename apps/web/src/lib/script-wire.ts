/** What the script routes answer (`apps/api/src/routes/scripts.ts`). */
import type { Mention } from "@/lib/mentions";
import type { ClientReviewStatus } from "@/lib/api-client";
import type {
  ReviewStatus,
  StaffReviewDecisionView,
  ScriptBlock,
  ScriptBlockChange,
  ScriptProductionStatus,
  ScriptVisibility,
} from "@repo/shared";
import type { OpenReviewRequest, Perm } from "./api-client";

export interface ScriptRow {
  id: string;
  projectId: string | null;
  title: string;
  visibility: ScriptVisibility;
  approvalStatus: "draft" | "in_review" | "approved";
  convertedProjectId: string | null;
  createdByUserId: string | null;
  updatedAt: string;
  productionStatus: ScriptProductionStatus;
  hook: string | null;
  targetPlatform: string | null;
  targetDurationSeconds: number | null;
  archivedAt: string | null;
  rowVersion: number;
  /** On a page of the list and on the script itself. */
  _perm?: Perm;
}

/** A note on the live draft: the team's. */
export interface DraftNote {
  id: string;
  blockId: string;
  authorName: string;
  body: string;
  resolvedAt: string | null;
  createdAt: string;
  mentions?: Mention[];
}

export interface ScriptDetail {
  script: ScriptRow & { _perm: Perm };
  comments: DraftNote[];
  _perm: Perm;
}

export interface ScriptVersionRow {
  id: string;
  scriptId: string;
  versionNumber: number;
  title: string;
  label: string;
  reason: string;
  isPublished: boolean;
  reviewStatus: ReviewStatus;
  isClientVisible: boolean;
  createdByName: string | null;
  createdAt: string;
  rowVersion: number;
}

export interface ScriptVersionDetail extends ScriptVersionRow {
  plainText: string;
  /** Null for a version from before blocks were kept. */
  content: ScriptBlock[] | null;
  openRequest: OpenReviewRequest | null;
  decisions: StaffReviewDecisionView[];
  _perm: Perm;
}

/** A note on a published version, as the team and the client read it. */
export interface VersionNote {
  id: string;
  parentId: string | null;
  blockId: string | null;
  author: string;
  body: string;
  audience: "internal" | "client";
  resolved: boolean;
  createdAt: string;
  perm?: Perm;
  mentions?: Mention[];
}

/** Either shape of a note on the wire: the team's names its author flat, the outside one does not. */
export interface WireVersionNote {
  id: string;
  parentId: string | null;
  blockId: string | null;
  authorDisplayName?: string;
  author?: { name: string | null };
  body?: string | Record<string, unknown> | null;
  plainText?: string | null;
  visibility?: "internal" | "client";
  resolvedAt: string | null;
  createdAt: string;
  _perm?: Perm;
  mentions?: Mention[];
}

export const toVersionNote = (row: WireVersionNote): VersionNote => ({
  id: row.id,
  parentId: row.parentId,
  blockId: row.blockId,
  author: row.authorDisplayName ?? row.author?.name ?? "Reviewer",
  body: typeof row.body === "string" ? row.body : (row.plainText ?? ""),
  // Only what was written to the client reaches anyone outside, and it says no audience.
  audience: row.visibility ?? "client",
  resolved: row.resolvedAt !== null,
  createdAt: row.createdAt,
  perm: row._perm,
  mentions: row.mentions,
});

export interface ScriptDiff {
  before: { id: string; versionNumber: number; label: string; createdAt: string };
  after: { id: string; versionNumber: number; label: string; createdAt: string };
  changes: ScriptBlockChange[];
}

/** A published version as a client or guest reads it. */
export interface OutsideScriptVersion {
  id: string;
  title: string;
  versionNumber: number;
  reviewStatus: ClientReviewStatus;
  publishedAt: string;
  content: ScriptBlock[];
  openRequest: { id: string; message: string | null; dueAt: string | null } | null;
  _perm: Perm;
}

/** The videos a client's version stands on, as they may see them. */
export interface OutsideScriptVideos {
  deliverables: Array<{ id: string; projectId: string; name: string }>;
  versions: Array<{ id: string; deliverableId: string; versionNumber: number; posterUrl?: string | null }>;
}

export interface PortalScriptRow {
  id: string;
  title: string;
  project: { id: string; name: string } | null;
  versionNumber: number;
  reviewStatus: OutsideScriptVersion["reviewStatus"];
  publishedAt: string;
}
