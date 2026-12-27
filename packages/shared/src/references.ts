/**
 * The one way a block, a card or a canvas learns what it points at (CANVAS-MODE-PLAN §6). What
 * is stored holds ids and nothing else, so each reader is shown what they may see at that moment.
 */
import { z } from "zod";
import { id } from "./input.js";
import type { ProcessingStatus, ProjectFileKind, ProjectFileMediaStatus, ReviewStatus } from "./review.js";
import { SCRIPT_BLOCK_ID_LENGTH, type ScriptProductionStatus } from "./script-limits.js";

export const REFERENCE_KINDS = ["task", "project_file", "library_item", "deliverable", "script", "storyboard_frame", "comment"] as const;
export type ReferenceKind = (typeof REFERENCE_KINDS)[number];
export const REFERENCES_LIMIT = 100;

export const referenceSchema = z
  .object({
    kind: z.enum(REFERENCE_KINDS),
    id,
    /** Of a video or a script: a version of another one is not available. */
    versionId: id.optional(),
    /** Of that version of a script. The blocks of a live draft are not looked up here. */
    blockId: id.max(SCRIPT_BLOCK_ID_LENGTH).optional(),
  })
  .refine((ref) => ref.versionId === undefined || ref.kind === "deliverable" || ref.kind === "script", { path: ["versionId"], message: "Only a video or a script has versions." })
  .refine((ref) => ref.blockId === undefined || (ref.kind === "script" && ref.versionId !== undefined), { path: ["blockId"], message: "A block is one of a script's version." });
export const resolveReferencesSchema = z.object({ refs: z.array(referenceSchema).min(1).max(REFERENCES_LIMIT) });
export type Reference = z.infer<typeof referenceSchema>;

export interface ReferenceViews {
  readonly task: {
    readonly id: string;
    readonly projectId: string;
    readonly title: string;
    readonly status: { readonly label: string; readonly color: string };
    readonly assignee: { readonly name: string } | null;
    readonly dueAt: Date | null;
  };
  readonly project_file: {
    readonly id: string;
    readonly projectId: string;
    readonly name: string;
    readonly fileKind: ProjectFileKind;
    readonly media: ProjectFileMediaStatus | "none";
    readonly durationMs: number | null;
    /** At most fifteen minutes good. The file itself is asked for where it is played. */
    readonly posterUrl: string | null;
    readonly playable: boolean;
  };
  readonly library_item: { readonly id: string; readonly title: string; readonly category: string; readonly fileKind: string; readonly fileName: string };
  readonly deliverable: {
    readonly id: string;
    readonly projectId: string;
    readonly name: string;
    /** The one asked for, else the current one. */
    readonly version: {
      readonly id: string;
      readonly versionNumber: number;
      readonly reviewStatus: ReviewStatus;
      readonly processingStatus: ProcessingStatus;
      readonly durationMs: number | null;
    } | null;
    readonly posterUrl: string | null;
    readonly playable: boolean;
  };
  readonly storyboard_frame: {
    readonly id: string;
    readonly storyboardId: string;
    readonly projectId: string;
    readonly shotNumber: string;
    readonly caption: string;
    readonly imageUrl: string | null;
  };
  /** A note, as a card on a canvas shows it. */
  readonly comment: { readonly id: string; readonly plainText: string; readonly authorName: string | null };
  readonly script: {
    readonly id: string;
    readonly projectId: string | null;
    readonly title: string;
    readonly productionStatus: ScriptProductionStatus;
    readonly isArchived: boolean;
    readonly version: { readonly id: string; readonly versionNumber: number; readonly label: string; readonly reviewStatus: ReviewStatus } | null;
    readonly block: { readonly id: string; readonly type: string; readonly text: string } | null;
  };
}
/** In the order of the request. One that is not available says nothing else, not even why. */
export type ResolvedReference =
  | { [Kind in ReferenceKind]: { readonly available: true; readonly kind: Kind; readonly view: ReferenceViews[Kind] } }[ReferenceKind]
  | { readonly available: false };
