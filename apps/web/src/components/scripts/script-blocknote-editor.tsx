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
  createReactBlockSpec,
  useCreateBlockNote,
} from "@blocknote/react";
import { BlockNoteView, darkDefaultTheme, type Theme } from "@blocknote/mantine";
import "@blocknote/mantine/style.css";
import { HocuspocusProvider } from "@hocuspocus/provider";
import {
  CheckSquareIcon,
  ClapperboardIcon,
  FilmIcon,
  LayersIcon,
  PaperclipIcon,
} from "lucide-react";
import * as Y from "yjs";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { collabColors } from "@/lib/design-tokens";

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

const ScriptSectionBlock = createReactBlockSpec(
  {
    type: "scriptSection" as const,
    propSchema: {
      title: { default: "Scene 1 — Hook" },
      durationSeconds: { default: "15" },
      notes: { default: "" },
    },
    content: "none" as const,
  },
  {
    render: (props) => (
      <div
        contentEditable={false}
        className="my-2 rounded-xl border border-amber-500/30 bg-raised p-3.5 text-foreground"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <LayersIcon className="size-4 text-amber-400" />
            <span className="text-xs font-medium uppercase tracking-wider text-amber-300">
              Production Section
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span>Est.</span>
            <input
              type="text"
              aria-label="Estimated seconds"
              value={props.block.props.durationSeconds}
              disabled={!props.editor.isEditable}
              onChange={(e) =>
                props.editor.updateBlock(props.block, {
                  props: { durationSeconds: e.target.value },
                })
              }
              className="w-12 rounded border border-border bg-background/60 px-1.5 py-0.5 text-center font-mono text-xs text-foreground"
            />
            <span>sec</span>
          </div>
        </div>
        <input
          type="text"
          aria-label="Section title"
          value={props.block.props.title}
          disabled={!props.editor.isEditable}
          onChange={(e) =>
            props.editor.updateBlock(props.block, {
              props: { title: e.target.value },
            })
          }
          placeholder="Section title (becomes a task on conversion)..."
          className="mt-2 w-full rounded-lg border border-border/70 bg-background/60 px-2.5 py-1.5 text-sm font-medium text-foreground focus:outline-none focus:ring-1 focus:ring-amber-400"
        />
        <input
          type="text"
          aria-label="Section notes"
          value={props.block.props.notes}
          disabled={!props.editor.isEditable}
          onChange={(e) =>
            props.editor.updateBlock(props.block, {
              props: { notes: e.target.value },
            })
          }
          placeholder="Visual / audio cues or editor notes..."
          className="mt-2 w-full rounded-lg border border-border/50 bg-background/40 px-2.5 py-1 text-xs text-muted-foreground focus:outline-none"
        />
      </div>
    ),
  },
);

const VideoEmbedBlock = createReactBlockSpec(
  {
    type: "videoEmbed" as const,
    propSchema: {
      title: { default: "Cut Preview" },
      versionLabel: { default: "v1" },
      url: { default: "" },
    },
    content: "none" as const,
  },
  {
    render: (props) => (
      <div
        contentEditable={false}
        className="my-2 flex flex-col gap-2 rounded-xl border border-border bg-raised p-3.5"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FilmIcon className="size-4 text-rose-400" />
            <span className="text-xs font-medium text-foreground">
              Video Cut Embed
            </span>
          </div>
          <span className="rounded-full bg-secondary px-2 py-0.5 font-mono text-xs text-muted-foreground">
            {props.block.props.versionLabel}
          </span>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <input
            type="text"
            aria-label="Video title"
            value={props.block.props.title}
            disabled={!props.editor.isEditable}
            onChange={(e) =>
              props.editor.updateBlock(props.block, {
                props: { title: e.target.value },
              })
            }
            placeholder="Video title..."
            className="rounded-lg border border-border bg-background/60 px-2.5 py-1 text-xs text-foreground"
          />
          <input
            type="text"
            aria-label="Video address"
            value={props.block.props.url}
            disabled={!props.editor.isEditable}
            onChange={(e) =>
              props.editor.updateBlock(props.block, {
                props: { url: e.target.value },
              })
            }
            placeholder="/projects/.../videos/..."
            className="rounded-lg border border-border bg-background/60 px-2.5 py-1 font-mono text-xs text-muted-foreground"
          />
        </div>
      </div>
    ),
  },
);

const TaskReferenceBlock = createReactBlockSpec(
  {
    type: "taskReference" as const,
    propSchema: {
      title: { default: "Linked Production Task" },
      status: { default: "In Progress" },
      url: { default: "/projects" },
    },
    content: "none" as const,
  },
  {
    render: (props) => (
      <div
        contentEditable={false}
        className="my-1.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-raised px-3 py-2"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <CheckSquareIcon className="size-4 shrink-0 text-emerald-400" />
          <input
            type="text"
            aria-label="Task title"
            value={props.block.props.title}
            disabled={!props.editor.isEditable}
            onChange={(e) =>
              props.editor.updateBlock(props.block, {
                props: { title: e.target.value },
              })
            }
            className="min-w-0 flex-1 bg-transparent text-xs font-medium text-foreground focus:outline-none"
          />
        </div>
        <input
          type="text"
          aria-label="Task status"
          value={props.block.props.status}
          disabled={!props.editor.isEditable}
          onChange={(e) =>
            props.editor.updateBlock(props.block, {
              props: { status: e.target.value },
            })
          }
          className="w-24 rounded-full border border-border bg-background/60 px-2 py-0.5 text-center text-xs text-muted-foreground"
        />
      </div>
    ),
  },
);

const AssetBlock = createReactBlockSpec(
  {
    type: "assetCard" as const,
    propSchema: {
      title: { default: "B-Roll / Reference Asset" },
      kind: { default: "Footage" },
      url: { default: "" },
    },
    content: "none" as const,
  },
  {
    render: (props) => (
      <div
        contentEditable={false}
        className="my-1.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-raised px-3 py-2"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <PaperclipIcon className="size-4 shrink-0 text-sky-400" />
          <input
            type="text"
            aria-label="Asset title"
            value={props.block.props.title}
            disabled={!props.editor.isEditable}
            onChange={(e) =>
              props.editor.updateBlock(props.block, {
                props: { title: e.target.value },
              })
            }
            className="min-w-0 flex-1 bg-transparent text-xs font-medium text-foreground focus:outline-none"
          />
        </div>
        <input
          type="text"
          aria-label="Asset kind"
          value={props.block.props.kind}
          disabled={!props.editor.isEditable}
          onChange={(e) =>
            props.editor.updateBlock(props.block, {
              props: { kind: e.target.value },
            })
          }
          className="w-20 rounded-md border border-border bg-background/60 px-2 py-0.5 text-center text-xs text-muted-foreground"
        />
      </div>
    ),
  },
);

const studioSchema = BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    scriptSection: ScriptSectionBlock(),
    videoEmbed: VideoEmbedBlock(),
    taskReference: TaskReferenceBlock(),
    assetCard: AssetBlock(),
  },
});

export type StudioBlockNoteEditor = typeof studioSchema.BlockNoteEditor;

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
  onSnapshotReady?: (getter: () => { sectionTitles: string[] }) => void;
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
            : "flex min-h-130 items-center justify-center rounded-2xl border border-border bg-surface p-4 sm:p-6"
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

function ScriptSurface({
  provider,
  ydoc,
  editable,
  userName,
  userColor = collabColors.default,
  flat = false,
  onSelectedBlockChange,
  onSnapshotReady,
}: Pick<LiveScript, "provider" | "ydoc"> &
  Omit<ScriptBlockNoteEditorProps, "scriptId" | "realtimeWsOrigin" | "onStatusChange">) {
  const editor = useCreateBlockNote(
    // Without this wrapper BlockNote ignores `collaboration`, and what is typed stays in the tab.
    withCollaboration({
      schema: studioSchema,
      domAttributes: { editor: { "aria-label": "Script" } },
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

  React.useEffect(() => {
    if (!onSnapshotReady) return;
    onSnapshotReady(() => {
      const sectionTitles: string[] = [];
      for (const blk of editor.document) {
        if (blk.type === "scriptSection") {
          const title = String(blk.props?.title ?? "").trim();
          if (title) sectionTitles.push(title);
        } else if (blk.type === "heading" && Array.isArray(blk.content)) {
          const text = blk.content
            .map((c) => ("text" in c ? String(c.text) : ""))
            .join("")
            .trim();
          if (text) sectionTitles.push(text);
        }
      }
      return { sectionTitles };
    });
  }, [editor, onSnapshotReady]);

  return (
    // A column that can be read: a line of the whole page is twice too long.
    <div className={cn("script-column w-full max-w-3xl", flat ? "min-h-64" : "mx-auto min-h-130")}>
      <BlockNoteView
        editor={editor as unknown as BlockNoteEditor}
        editable={editable}
        theme={studioBlockNoteTheme}
        slashMenu={false}
        onSelectionChange={() => {
          try {
            const pos = editor.getTextCursorPosition();
            if (pos?.block?.id) {
              onSelectedBlockChange?.(pos.block.id);
            }
          } catch {
            // Ignore when selection is outside
          }
        }}
      >
        <SuggestionMenuController
          triggerCharacter="/"
          getItems={async (query) => {
            const defaults = getDefaultSlashMenuItems(
              editor as unknown as BlockNoteEditor,
            );
            const customItems = [
              {
                title: "Production Section",
                subtext: "Scene, hook, or CTA block (converts to task)",
                group: "Studio",
                icon: <ClapperboardIcon className="size-4 text-amber-400" />,
                aliases: ["section", "scene", "hook"],
                onItemClick: () => {
                  insertOrUpdateBlockForSlashMenu(
                    editor as unknown as BlockNoteEditor,
                    { type: "scriptSection" } as never,
                  );
                },
              },
              {
                title: "Video Cut Embed",
                subtext: "Link a video version or preview",
                group: "Studio",
                icon: <FilmIcon className="size-4 text-rose-400" />,
                aliases: ["video", "cut", "preview"],
                onItemClick: () => {
                  insertOrUpdateBlockForSlashMenu(
                    editor as unknown as BlockNoteEditor,
                    { type: "videoEmbed" } as never,
                  );
                },
              },
              {
                title: "Task Reference",
                subtext: "Embed a live project task chip",
                group: "Studio",
                icon: <CheckSquareIcon className="size-4 text-emerald-400" />,
                aliases: ["task", "todo"],
                onItemClick: () => {
                  insertOrUpdateBlockForSlashMenu(
                    editor as unknown as BlockNoteEditor,
                    { type: "taskReference" } as never,
                  );
                },
              },
              {
                title: "Asset Card",
                subtext: "Attach B-roll, LUT, or reference file",
                group: "Studio",
                icon: <PaperclipIcon className="size-4 text-sky-400" />,
                aliases: ["asset", "broll", "file"],
                onItemClick: () => {
                  insertOrUpdateBlockForSlashMenu(
                    editor as unknown as BlockNoteEditor,
                    { type: "assetCard" } as never,
                  );
                },
              },
            ];
            const combined = [...customItems, ...defaults];
            const q = query.trim().toLowerCase();
            if (!q) return combined;
            return combined.filter(
              (item) =>
                item.title.toLowerCase().includes(q) ||
                item.aliases?.some((a) => a.toLowerCase().includes(q)),
            );
          }}
        />
      </BlockNoteView>
    </div>
  );
}
