"use client";

import * as React from "react";
import {
  BlockNoteSchema,
  defaultBlockSpecs,
  getDefaultSlashMenuItems,
  insertOrUpdateBlockForSlashMenu,
  type BlockNoteEditor,
} from "@blocknote/core";
import { withCollaboration } from "@blocknote/core/yjs";
import {
  SuggestionMenuController,
  useCreateBlockNote,
  DeleteLinkButton,
  EditLinkButton,
  LinkToolbar,
  LinkToolbarController,
  OpenLinkButton,
  type LinkToolbarProps,
} from "@blocknote/react";
import { BlockNoteView, darkDefaultTheme, type Theme } from "@blocknote/mantine";
import "@blocknote/mantine/style.css";
import { HocuspocusProvider } from "@hocuspocus/provider";
import type { ScriptBlock } from "@repo/shared";
import * as Y from "yjs";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { collabColors } from "@/lib/design-tokens";
import { safeHref } from "@/lib/safe-href";
import { hasMedia, readMedia, type ScriptMedia } from "@/lib/script-media";
import {
  assetCardBlock,
  BlockActionsContext,
  sceneBlock,
  scriptSectionBlock,
  shotBlock,
  taskReferenceBlock,
  videoEmbedBlock,
} from "./blocks";
import type { PickKind } from "./media-picker";
import { ReferencesProvider } from "./references";

const studioBlockNoteTheme: Theme = {
  ...darkDefaultTheme,
  colors: {
    ...darkDefaultTheme.colors,
    editor: {
      text: "var(--fg-primary)",
      background: "var(--bg-canvas)",
    },
    menu: {
      text: "var(--fg-primary)",
      background: "var(--bg-raised)",
    },
    tooltip: {
      text: "var(--fg-primary)",
      background: "var(--bg-selected)",
    },
    hovered: {
      text: "var(--fg-strong)",
      background: "var(--bg-selected)",
    },
    selected: {
      text: "var(--fg-strong)",
      background: "var(--bg-selected)",
    },
    disabled: {
      text: "var(--fg-disabled)",
      background: "var(--bg-raised)",
    },
    border: "var(--border-subtle)",
    sideMenu: "var(--fg-muted)",
    highlights: darkDefaultTheme.colors.highlights,
  },
  borderRadius: 2,
  fontFamily: "var(--font-sans)",
};

const studioSchema = BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    scriptSection: scriptSectionBlock(),
    sceneBlock: sceneBlock(),
    shotBlock: shotBlock(),
    videoEmbed: videoEmbedBlock(),
    taskReference: taskReferenceBlock(),
    assetCard: assetCardBlock(),
  },
});

export type StudioBlockNoteEditor = typeof studioSchema.BlockNoteEditor;

/** Where new blocks land: beside a block, or (without one) at the caret, else at the end. */
export interface InsertAt {
  blockId: string;
  placement: "before" | "after";
}

export interface NewBlock {
  type: "scriptSection" | "sceneBlock" | "shotBlock" | "videoEmbed" | "assetCard" | "paragraph";
  props?: Record<string, string | boolean>;
  content?: string;
}

/** What the page around the editor may do with it. */
export interface ScriptEditorHandle {
  insert: (blocks: NewBlock[], at?: InsertAt) => void;
  setProps: (blockId: string, props: Record<string, string | boolean>) => void;
  show: (blockId: string) => void;
}

export interface ScriptBlockNoteEditorProps {
  scriptId: string;
  editable: boolean;
  userName: string;
  userColor?: string;
  realtimeWsOrigin: string;
  /** No box around it, as DESIGN_SYSTEM section 12 asks. */
  flat?: boolean;
  onStatusChange?: (status: LiveStatus) => void;
  onSelectedBlockChange?: (blockId: string) => void;
  /** The blocks as they are now, after each change of this person or another. */
  onDocumentChange?: (blocks: ScriptBlock[]) => void;
  onReady?: (handle: ScriptEditorHandle | null) => void;
  /** Videos and files dragged in from the project. Left out where the script has no project. */
  onDropMedia?: (items: ScriptMedia[], at: InsertAt | undefined) => void;
  onPick?: (kind: PickKind, blockId?: string) => void;
  /** Sections for a script that is still empty. */
  startWith?: readonly string[];
}

/**
 * `offline` had the script and still shows it; `unreachable` never got it. The last
 * three are final: the provider is stopped and only a reload starts again.
 */
export type LiveStatus = "opening" | "unreachable" | "live" | "offline" | "refused" | "evicted" | "too-large";

/** The live server's own close codes (`yjs-guard.ts`). Any other close is a dropped connection. */
const CLOSED_FOR_GOOD: Record<number, LiveStatus> = { 4403: "evicted", 4413: "too-large" };
/** A server that takes the connection and says nothing never closes it, so the wait has an end. */
const OPENING_MS = 10_000;

const STATUS_TEXT: Record<Exclude<LiveStatus, "live">, string> = {
  opening: "Opening the live script…",
  unreachable: "The live server cannot be reached. Still trying.",
  offline: "You are offline. What you type stays in this tab and is saved when the connection is back.",
  refused: "This script could not be opened. Reload the page to try again.",
  evicted: "Your access to this script changed. Reload the page to continue.",
  "too-large": "This script is too large to save. Your latest changes are not saved: copy them, then reload the page.",
};

interface LiveScript {
  provider: HocuspocusProvider;
  ydoc: Y.Doc;
  status: LiveStatus;
  readOnly: boolean;
}

/**
 * The live document is the only source of the script (SV1b): nothing is shown or
 * can be typed before the first sync, since words typed into a document that is
 * still empty would compete with the script instead of joining it.
 */
export function ScriptBlockNoteEditor({
  scriptId,
  realtimeWsOrigin,
  editable,
  onStatusChange,
  ...surface
}: ScriptBlockNoteEditorProps) {
  const [live, setLive] = React.useState<LiveScript | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  const reportStatus = React.useRef(onStatusChange);
  React.useEffect(() => {
    reportStatus.current = onStatusChange;
  }, [onStatusChange]);

  // Made in the effect, so that the one it cleans up is never the one on screen.
  React.useEffect(() => {
    // A provider still reports after it was replaced; what it says is about another script.
    let cancelled = false;
    let status: LiveStatus = "opening";
    let readOnly = false;
    const ydoc = new Y.Doc();
    const become = (next: LiveStatus) => {
      if (cancelled || status === "refused" || status === "evicted" || status === "too-large") return;
      status = next;
      setLive({ provider, ydoc, status, readOnly });
      reportStatus.current?.(status);
    };
    const provider = new HocuspocusProvider({
      url: `${realtimeWsOrigin}/yjs`,
      name: `script:${scriptId}`,
      document: ydoc,
      onAuthenticated: ({ scope }) => {
        readOnly = scope === "readonly";
      },
      onSynced: () => {
        clearTimeout(opening);
        become("live");
      },
      // Also called for a connection that never opened.
      onClose: ({ event }) => {
        const final = CLOSED_FOR_GOOD[event.code];
        if (final) {
          become(final);
          // It would connect again by itself, and be closed again.
          provider.disconnect();
        } else {
          become(status === "live" || status === "offline" ? "offline" : "unreachable");
        }
      },
      onAuthenticationFailed: () => become("refused"),
    });
    const opening = setTimeout(() => become("unreachable"), OPENING_MS);
    become("opening");
    return () => {
      cancelled = true;
      clearTimeout(opening);
      provider.destroy();
      ydoc.destroy();
    };
  }, [scriptId, realtimeWsOrigin, attempt]);

  const status = live?.status ?? "opening";
  const canType = editable && !live?.readOnly;
  let notice: string | null;
  if (status === "live") notice = editable && !canType ? "You can read this script but not change it." : null;
  else if (status === "offline" && !canType) notice = "You are offline.";
  else notice = STATUS_TEXT[status];
  const retry =
    status === "unreachable"
      ? () => setAttempt((n) => n + 1)
      : // The same provider: a new one would drop what was typed offline.
        status === "offline"
        ? () => void live?.provider.connect()
        : null;
  const message = notice ? (
    <div role="status" className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
      <span>{notice}</span>
      {retry ? (
        <Button size="sm" variant="secondary" onClick={retry}>
          Try again
        </Button>
      ) : null}
    </div>
  ) : null;

  if (!live || !(status === "live" || status === "offline" || status === "too-large")) {
    return (
      <div
        className={
          surface.flat
            ? "flex min-h-24 items-center"
            : "flex min-h-130 items-center justify-center py-6"
        }
      >
        {message}
      </div>
    );
  }
  return (
    <div className="space-y-3">
      {message}
      <ScriptSurface
        key={live.ydoc.guid}
        provider={live.provider}
        ydoc={live.ydoc}
        editable={canType && status !== "too-large"}
        {...surface}
      />
    </div>
  );
}

const MEDIA_ITEMS = [
  { kind: "video", title: "Video", subtext: "A video of this project", aliases: ["video", "cut", "edited"] },
  { kind: "image", title: "Picture", subtext: "A picture of this project", aliases: ["image", "picture", "photo"] },
  { kind: "file", title: "File", subtext: "Footage, sound or any other file", aliases: ["file", "raw", "footage", "asset"] },
] as const;

/** The editor's own blocks for a file or an address: they would store a URL. */
const NOT_OFFERED = new Set(["Image", "Video", "Audio", "File"]);

function ScriptSurface({
  provider,
  ydoc,
  editable,
  userName,
  userColor = collabColors.default,
  flat = false,
  onSelectedBlockChange,
  onDocumentChange,
  onReady,
  onDropMedia,
  onPick,
  startWith,
}: Pick<LiveScript, "provider" | "ydoc"> &
  Omit<ScriptBlockNoteEditorProps, "scriptId" | "realtimeWsOrigin" | "onStatusChange">) {
  const editor = useCreateBlockNote(
    // Without this wrapper BlockNote ignores `collaboration`, and what is typed stays in the tab.
    withCollaboration({
      schema: studioSchema,
      domAttributes: { editor: { "aria-label": "Script" } },
      // The editor's own list also lets through ftp, tel, file addresses of this site and more.
      links: { isValidLink: (href: string) => safeHref(href) !== null, onClick: openSafeLink },
      collaboration: {
        provider: { awareness: provider.awareness ?? undefined },
        fragment: ydoc.getXmlFragment("document-store"),
        user: {
          name: userName || "Studio Member",
          color: userColor,
        },
      },
    }),
    [provider, ydoc, userName, userColor],
  );
  /** Until the caret was put somewhere, "at the caret" would mean the very start. */
  const hasCaret = React.useRef(false);

  const report = React.useRef(onDocumentChange);
  React.useEffect(() => {
    report.current = onDocumentChange;
  }, [onDocumentChange]);
  const tell = React.useCallback(() => report.current?.(editor.document as unknown as ScriptBlock[]), [editor]);
  React.useEffect(tell, [tell]);

  React.useEffect(() => {
    if (!onReady) return;
    onReady({
      insert: (blocks, at) => {
        const last = editor.document.at(-1)!;
        const reference = at?.blockId ?? (hasCaret.current ? editor.getTextCursorPosition().block.id : last.id);
        editor.insertBlocks(blocks as never, reference, at?.placement ?? "after");
      },
      setProps: (blockId, props) => {
        if (editor.getBlock(blockId)) editor.updateBlock(blockId, { props } as never);
      },
      show: (blockId) => {
        const node = [...(editor.domElement?.querySelectorAll("[data-id]") ?? [])].find((found) => found.getAttribute("data-id") === blockId);
        node?.scrollIntoView({ block: "center" });
      },
    });
    return () => onReady(null);
  }, [editor, onReady]);

  // Once, after the first sync: only a script that holds nothing is given a template.
  const sections = React.useRef(startWith);
  React.useEffect(() => {
    const titles = sections.current;
    sections.current = undefined;
    if (!titles?.length || !editable) return;
    const [only, ...rest] = editor.document;
    if (rest.length > 0 || only?.type !== "paragraph" || (only.content as unknown[]).length > 0) return;
    editor.replaceBlocks(
      editor.document,
      titles.flatMap((title) => [{ type: "scriptSection" as const, props: { title } }, { type: "paragraph" as const }]),
    );
  }, [editor, editable]);

  const [line, setLine] = React.useState<number | null>(null);
  /** The block under the pointer, and which half of it: no API of the editor says it (§12.1). */
  const placeOf = (event: React.DragEvent) => {
    const block = (event.target as Element).closest?.('[data-node-type="blockContainer"]');
    const blockId = block?.getAttribute("data-id");
    if (!block || !blockId) return { at: undefined, y: event.currentTarget.getBoundingClientRect().bottom };
    const box = block.getBoundingClientRect();
    const before = event.clientY < box.top + box.height / 2;
    return { at: { blockId, placement: before ? ("before" as const) : ("after" as const) }, y: before ? box.top : box.bottom };
  };
  const takes = (event: React.DragEvent) => {
    if (!editable || !onDropMedia || !hasMedia(event.dataTransfer)) return false;
    event.preventDefault();
    // Or the editor would take it for text.
    event.stopPropagation();
    return true;
  };

  return (
    // A column that can be read: a line of the whole page is twice too long.
    <div
      className={cn("script-column relative w-full max-w-3xl", flat ? "min-h-64" : "mx-auto min-h-130")}
      onDragOverCapture={(event) => {
        if (!takes(event)) return;
        event.dataTransfer.dropEffect = "copy";
        setLine(placeOf(event).y - event.currentTarget.getBoundingClientRect().top);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setLine(null);
      }}
      onDropCapture={(event) => {
        if (!takes(event)) return;
        setLine(null);
        onDropMedia!(readMedia(event.dataTransfer), placeOf(event).at);
      }}
      // A link written by somebody else is followed only where its address is a web or mail one.
      onClickCapture={blockUnsafeLink}
      onAuxClickCapture={blockUnsafeLink}
    >
      {line === null ? null : <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 h-0.5 bg-accent-text" style={{ top: line }} />}
      <ReferencesBoundary editor={editor} onPick={onPick}>
        <BlockNoteView
          editor={editor as unknown as BlockNoteEditor}
          editable={editable}
          theme={studioBlockNoteTheme}
          slashMenu={false}
          linkToolbar={false}
          onChange={tell}
          onSelectionChange={() => {
            try {
              const pos = editor.getTextCursorPosition();
              if (pos?.block?.id) {
                if (editor.isFocused()) hasCaret.current = true;
                onSelectedBlockChange?.(pos.block.id);
              }
            } catch {
              // Ignore when selection is outside
            }
          }}
        >
          <LinkToolbarController linkToolbar={ScriptLinkToolbar} />
          <SuggestionMenuController
            triggerCharacter="/"
            getItems={async (query) => {
              const insert = (block: NewBlock) => () =>
                void insertOrUpdateBlockForSlashMenu(editor as unknown as BlockNoteEditor, block as never);
              const studio = [
                { title: "Section", subtext: "Hook, body or call to action", aliases: ["section", "hook"], onItemClick: insert({ type: "scriptSection" }) },
                { title: "Scene", subtext: "Heading, location and time of day", aliases: ["scene"], onItemClick: insert({ type: "sceneBlock" }) },
                { title: "Shot", subtext: "What is seen, for the shot list", aliases: ["shot"], onItemClick: insert({ type: "shotBlock" }) },
                ...(onPick ? MEDIA_ITEMS.map(({ kind, title, subtext, aliases }) => ({ title, subtext, aliases: [...aliases], onItemClick: () => onPick(kind) })) : []),
              ].map((item) => ({ ...item, group: "Studio" }));
              const defaults = getDefaultSlashMenuItems(editor as unknown as BlockNoteEditor).filter((item) => !NOT_OFFERED.has(item.title));
              const combined = [...studio, ...defaults];
              const q = query.trim().toLowerCase();
              if (!q) return combined;
              return combined.filter(
                (item) => item.title.toLowerCase().includes(q) || item.aliases?.some((a) => a.toLowerCase().includes(q)),
              );
            }}
          />
        </BlockNoteView>
      </ReferencesBoundary>
    </div>
  );
}

function openSafeLink(event: MouseEvent) {
  const href = safeHref((event.target as Element).closest?.("a[href]")?.getAttribute("href") ?? "");
  if (href) window.open(href, "_blank", "noopener,noreferrer");
}

/** The editor's link buttons, without "Open" for an address a script may not lead to. */
function ScriptLinkToolbar(props: LinkToolbarProps) {
  return (
    <LinkToolbar {...props}>
      <EditLinkButton {...props} />
      {safeHref(props.url) ? <OpenLinkButton url={props.url} /> : null}
      <DeleteLinkButton {...props} />
    </LinkToolbar>
  );
}

function blockUnsafeLink(event: React.MouseEvent) {
  const anchor = (event.target as Element).closest?.("a[href]");
  if (anchor && !safeHref(anchor.getAttribute("href"))) event.preventDefault();
}

/** The references of the document as it is now, for the cards in it. */
function ReferencesBoundary({
  editor,
  onPick,
  children,
}: {
  editor: { document: unknown; onChange: (callback: () => void) => (() => void) | undefined };
  onPick: ScriptBlockNoteEditorProps["onPick"];
  children: React.ReactNode;
}) {
  const [blocks, setBlocks] = React.useState(() => editor.document as ScriptBlock[]);
  React.useEffect(() => {
    const read = () => setBlocks(editor.document as ScriptBlock[]);
    // What the live document held is put in as the view mounts: after the first render, before anyone listens.
    read();
    return editor.onChange(read);
  }, [editor]);
  const actions = React.useMemo(() => ({ linkFootage: (blockId: string) => onPick?.("footage", blockId) }), [onPick]);
  return (
    <BlockActionsContext value={actions}>
      <ReferencesProvider blocks={blocks}>{children}</ReferencesProvider>
    </BlockActionsContext>
  );
}
