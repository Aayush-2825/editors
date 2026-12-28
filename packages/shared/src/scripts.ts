/** Scripts (SCRIPTS-V2-PLAN): limits, what a document looks like as blocks, and the API's shapes. */
import { z } from "zod";
import { id, text } from "./input.js";
import { pageQuerySchema } from "./pagination.js";
import { SCRIPT_VISIBILITIES } from "./phase6.js";
import { SHARE_LINK_SCOPE_TYPES, type ShareLinkScopeType } from "./review.js";
import { SCRIPT_PRODUCTION_STATUSES } from "./script-limits.js";
import { expectedRowVersionSchema } from "./statuses.js";

/** People a restricted script is shared with by name. */
export const SCRIPT_MEMBERS_LIMIT = 50;

/** What a review request is about; `rr_subject_check` ties the columns to it. */
export const REVIEW_SUBJECT_KINDS = ["version", "script_version", "storyboard_version"] as const;
export type ReviewSubjectKind = (typeof REVIEW_SUBJECT_KINDS)[number];

/** A link's scope as stored. */
export const STORED_LINK_SCOPES = [...SHARE_LINK_SCOPE_TYPES, "script", "storyboard", "canvas"] as const;
export type StoredLinkScope = ShareLinkScopeType | "script" | "storyboard" | "canvas";

/* A document as blocks: what `script_versions.content` holds. */

export type ScriptBlockProps = Record<string, string | number | boolean>;
export interface ScriptText {
  readonly type: "text";
  readonly text: string;
  /** `bold: true`, `textColor: "red"`. */
  readonly styles: ScriptBlockProps;
}
export type ScriptInline = ScriptText | { readonly type: "link"; readonly href: string; readonly content: readonly ScriptText[] };
export interface ScriptTableContent {
  readonly type: "tableContent";
  readonly rows: readonly { readonly cells: readonly { readonly type: "tableCell"; readonly props: ScriptBlockProps; readonly content: readonly ScriptInline[] }[] }[];
}
export interface ScriptBlock {
  readonly id: string;
  readonly type: string;
  readonly props: ScriptBlockProps;
  /** Missing for a block without text, such as a card. */
  readonly content?: readonly ScriptInline[] | ScriptTableContent;
  readonly children: readonly ScriptBlock[];
}
/** A document nested deeper than this is written flat from here on: no reader has to follow it down. */
export const SCRIPT_BLOCK_DEPTH = 20;

const wordsOf = (content: readonly ScriptInline[]): string =>
  content.map((part) => (part.type === "link" ? part.content.map((inner) => inner.text).join("") : part.text)).join("");

/** The words of one block without those below it. A section gives its title; its notes are the team's. */
export function scriptBlockText(block: Pick<ScriptBlock, "type" | "props" | "content">): string {
  if (block.type === "scriptSection") return String(block.props.title ?? "");
  if (block.content === undefined) return "";
  if ("rows" in block.content) return block.content.rows.map((row) => row.cells.map((cell) => wordsOf(cell.content)).join("\t")).join("\n");
  return wordsOf(block.content);
}

/** Every block in reading order, those inside others too. */
export function* eachScriptBlock(blocks: readonly ScriptBlock[]): Generator<ScriptBlock> {
  for (const block of blocks) {
    yield block;
    yield* eachScriptBlock(block.children);
  }
}

/** Block types that show another object, and the property that names it (SCRIPTS-V2-PLAN §5.3). */
export interface ScriptReference {
  readonly blockId: string;
  readonly kind: "task" | "project_file" | "library_item" | "deliverable";
  readonly id: string;
  readonly versionId?: string;
}
const prop = (block: ScriptBlock, name: string) => {
  const value = block.props[name];
  return typeof value === "string" && value !== "" ? value : undefined;
};
function referenceOf(block: ScriptBlock): ScriptReference | null {
  const at = { blockId: block.id };
  const [taskId, assetId, deliverableId, versionId] = ["taskId", "assetId", "deliverableId", "versionId"].map((name) => prop(block, name));
  if (block.type === "taskReference" && taskId) return { ...at, kind: "task", id: taskId };
  if (block.type === "assetCard" && assetId) return { ...at, kind: block.props.kind === "library_item" ? "library_item" : "project_file", id: assetId };
  if (block.type === "videoEmbed" && deliverableId) return { ...at, kind: "deliverable", id: deliverableId, ...(versionId ? { versionId } : {}) };
  return null;
}
export const scriptReferences = (blocks: readonly ScriptBlock[]): ScriptReference[] =>
  [...eachScriptBlock(blocks)].flatMap((block) => referenceOf(block) ?? []);

/* What a client or guest reads of a version (SCRIPTS-V2-PLAN §3). */

const TEXT_BLOCKS = ["paragraph", "heading", "quote", "bulletListItem", "numberedListItem", "checkListItem", "toggleListItem", "codeBlock", "divider", "table"];
const LOOKS = ["backgroundColor", "textColor", "textAlignment", "level", "isToggleable", "checked", "start", "language", "colspan", "rowspan", "colwidth"];
const STYLES = ["bold", "italic", "underline", "strike", "code", "textColor", "backgroundColor"];
/** The blocks that may leave the team, each with the properties that go along. Any other is not sent: a new kind is added here on purpose. */
const OUTSIDE_PROPS: ReadonlyMap<string, readonly string[]> = new Map([
  ...TEXT_BLOCKS.map((type) => [type, LOOKS] as const),
  // Its notes are the team's.
  ["scriptSection", ["title", "durationSeconds"]],
  // Ids alone: the words on an older card are its writer's, whoever may open the video.
  ["videoEmbed", ["deliverableId", "versionId", "frame"]],
]);
const only = (props: ScriptBlockProps, names: readonly string[]): ScriptBlockProps =>
  Object.fromEntries(Object.entries(props).filter(([name]) => names.includes(name)));
const outsideText = ({ text, styles }: ScriptText): ScriptText => ({ type: "text", text, styles: only(styles, STYLES) });
/** A link may lead to the web or to mail. */
const OUTSIDE_HREF = /^(https?|mailto):/i;
/** Text and links; an inline node of any other kind stays inside, as an unknown block does. */
const outsideInline = (parts: readonly ScriptInline[]): ScriptInline[] =>
  parts.flatMap((part): ScriptInline[] => {
    if (part.type === "text") return [outsideText(part)];
    if (part.type !== "link") return [];
    const content = part.content.filter((inner) => inner.type === "text").map(outsideText);
    return OUTSIDE_HREF.test(part.href) ? [{ type: "link", href: part.href, content }] : content;
  });
const outsideContent = (content: readonly ScriptInline[] | ScriptTableContent): readonly ScriptInline[] | ScriptTableContent =>
  "rows" in content
    ? {
        type: content.type,
        rows: content.rows.map(({ cells }) => ({ cells: cells.map((cell) => ({ type: cell.type, props: only(cell.props, LOOKS), content: outsideInline(cell.content) })) })),
      }
    : outsideInline(content);

/**
 * The document for someone outside: text, sections, and the videos `mayOpen` allows. A block that
 * may not leave goes with everything below it, and nothing says that it was there.
 */
export function outsideScriptBlocks(blocks: readonly ScriptBlock[], mayOpen: (video: ScriptReference) => boolean): ScriptBlock[] {
  return blocks.flatMap((block): ScriptBlock[] => {
    const names = OUTSIDE_PROPS.get(block.type);
    if (!names) return [];
    if (block.type === "videoEmbed") {
      const video = referenceOf(block);
      if (!video || !mayOpen(video)) return [];
    }
    const { id, type, content } = block;
    return [{ id, type, props: only(block.props, names), ...(content === undefined ? {} : { content: outsideContent(content) }), children: outsideScriptBlocks(block.children, mayOpen) }];
  });
}

/** How many blocks no client or guest will get, whoever they are. A video some of them may open is not counted. */
export const strippedScriptBlocks = (blocks: readonly ScriptBlock[]): number =>
  [...eachScriptBlock(blocks)].length - [...eachScriptBlock(outsideScriptBlocks(blocks, () => true))].length;

/* The API. */

/**
 * Without `limit` and `cursor` every script is answered at once, as the present web app reads
 * them; it goes with P4-B2.
 */
export const scriptsQuerySchema = z.object({
  projectId: id.optional(),
  status: z.enum(SCRIPT_PRODUCTION_STATUSES).optional(),
  search: text(120).optional(),
  /** Left out, only those that are not archived when paged, and all of them when not. */
  archived: z.enum(["true", "false"]).optional(),
  cursor: pageQuerySchema.shape.cursor,
  limit: pageQuerySchema.shape.limit.unwrap().optional(),
});

export const scriptAccessSchema = z.object({
  visibility: z.enum(SCRIPT_VISIBILITIES),
  /** Whom a restricted script is shared with; the whole list. */
  userIds: z.array(id).max(SCRIPT_MEMBERS_LIMIT),
  expectedRowVersion: expectedRowVersionSchema,
});

export const scriptRowVersionSchema = z.object({ expectedRowVersion: expectedRowVersionSchema });
export const deleteScriptQuerySchema = z.object({ expectedRowVersion: z.coerce.number().pipe(expectedRowVersionSchema) });
export const scriptDiffQuerySchema = z.object({ against: id });

export interface ScriptBlockChange {
  readonly blockId: string;
  readonly type: string;
  readonly change: "added" | "removed" | "changed" | "same";
  /** Null where the block is not in that version. */
  readonly before: string | null;
  readonly after: string | null;
}

/* The live server (`apps/realtime`) is the only one that opens a document; the API asks it. */

/** Redis pub/sub channel of `liveScriptRequestSchema`. */
export const LIVE_SCRIPT_CHANNEL = "realtime:script";
/** A list that the answer is pushed to, once, and that goes by itself. */
export const liveScriptReplyKey = (requestId: string) => `realtime:script:reply:${requestId}`;
export const LIVE_SCRIPT_REPLY_TTL_SECONDS = 30;

const liveScript = { requestId: z.uuid(), scriptId: id, /** Not started after this (epoch ms): nobody waits for it any more. */ until: z.number() };
export const liveScriptRequestSchema = z.discriminatedUnion("kind", [
  /** The document as everyone has it at this moment. */
  z.object({ ...liveScript, kind: z.literal("read") }),
  /** Puts a version's text in place of the text, as an edit of its own, and keeps the old one as a version. */
  z.object({
    ...liveScript,
    kind: z.literal("restore"),
    versionId: id,
    actorUserId: id,
    ipAddress: z.string().nullable(),
    userAgent: z.string().nullable(),
  }),
]);
export type LiveScriptRequest = z.infer<typeof liveScriptRequestSchema>;

/** One moment of a document, its parts from the same state. */
export interface ScriptSnapshot {
  /** The Yjs state, base64. */
  readonly yjsState: string;
  readonly plainText: string;
  readonly content: ScriptBlock[];
}
export const LIVE_SCRIPT_REFUSALS = ["SCRIPT_NOT_FOUND", "VERSION_NOT_FOUND", "FORBIDDEN", "SCRIPT_ARCHIVED", "DOCUMENT_TOO_LARGE", "FAILED"] as const;
export type LiveScriptRefusal = (typeof LIVE_SCRIPT_REFUSALS)[number];
export type LiveScriptReply =
  | { readonly ok: true; readonly snapshot?: ScriptSnapshot }
  | { readonly ok: false; readonly code: LiveScriptRefusal };

/** On `REALTIME_ACCESS_CHANNEL`: who may open or edit this script may have changed; each open connection is asked again. */
export const scriptAccessMessageSchema = z.object({ workspaceId: z.string().min(1), scriptId: z.string().min(1), change: z.literal("script_access") });
export type ScriptAccessMessage = z.infer<typeof scriptAccessMessageSchema>;
