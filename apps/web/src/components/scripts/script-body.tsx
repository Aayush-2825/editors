"use client";

/** The script itself: the live editor, its other views and what is added to it. */
import * as React from "react";
import type { ScriptBlock } from "@repo/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";
import { getRealtimeWsOrigin } from "@/lib/realtime-url";
import { fileIdsOf } from "@/lib/script-doc";
import { blockFor, type ScriptMedia } from "@/lib/script-media";
import { LazyScriptEditor } from "./live-script";
import { MediaPicker, type PickKind } from "./media-picker";
import { ReferencesProvider } from "./references";
import type { InsertAt, LiveStatus, NewBlock, ScriptEditorHandle } from "./script-blocknote-editor";
import { RunningTimeLine, ShotList, TwoColumns } from "./script-views";

const VIEWS = [
  { value: "document", label: "Document" },
  { value: "columns", label: "Two columns" },
  { value: "shots", label: "Shot list" },
] as const;

type Media = Exclude<ScriptMedia, { type: "folder" }>;
const EMPTY: ScriptBlock[] = [];

export interface ScriptBodyProps {
  scriptId: string;
  title: string;
  projectId: string | null;
  editable: boolean;
  targetSeconds: number | null;
  userName: string;
  startWith?: readonly string[];
  onStatusChange?: (status: LiveStatus) => void;
  onSelectedBlockChange?: (blockId: string) => void;
  onDocumentChange?: (blocks: ScriptBlock[]) => void;
  /** What the page asks of the editor, and how others hand it media. */
  onReady?: (api: { handle: ScriptEditorHandle; add: (items: ScriptMedia[]) => void } | null) => void;
}

export function ScriptBody({ scriptId, title, projectId, editable, targetSeconds, userName, startWith, onStatusChange, onSelectedBlockChange, onDocumentChange, onReady }: ScriptBodyProps) {
  const { push } = useToast();
  const [view, setView] = React.useState<(typeof VIEWS)[number]["value"]>("document");
  const [blocks, setBlocks] = React.useState(EMPTY);
  const [live, setLive] = React.useState<LiveStatus>("opening");
  const [handle, setHandle] = React.useState<ScriptEditorHandle | null>(null);
  const [picking, setPicking] = React.useState<{ kind: PickKind; blockId?: string } | null>(null);
  /** A drop or a choice with a text note in it: link it or paste its words? */
  const [asking, setAsking] = React.useState<{ items: Media[]; at?: InsertAt } | null>(null);

  const insert = React.useCallback(
    async (items: Media[], at: InsertAt | undefined, isPasted: boolean) => {
      if (!handle) return;
      const made: NewBlock[] = [];
      for (const item of items) {
        if (!(isPasted && item.type === "file" && item.isNote)) {
          made.push(blockFor(item));
          continue;
        }
        try {
          const { url } = await api.getRawFileUrl(item.projectId, item.fileId, "download");
          const response = await fetch(url);
          if (!response.ok) throw new Error("not read");
          for (const words of (await response.text()).split(/\r?\n/)) made.push({ type: "paragraph", content: words });
        } catch (error) {
          push({ message: errorCopy(error, "The note's text could not be read. Link the file instead."), tone: "urgent" });
          return;
        }
      }
      if (made.length > 0) handle.insert(made, at);
    },
    [handle, push],
  );

  const add = React.useCallback(
    (items: ScriptMedia[], at?: InsertAt) => {
      if (!editable) return;
      if (items.some((item) => item.type === "folder")) push({ message: "Open the folder and drag the files.", tone: "attention" });
      const media = items.filter((item): item is Media => item.type !== "folder");
      const own = media.filter((item) => item.projectId === projectId);
      if (own.length < media.length) push({ message: "Only this project's videos and files can be added.", tone: "attention" });
      if (own.length === 0) return;
      setView("document");
      if (own.some((item) => item.type === "file" && item.isNote)) setAsking({ items: own, at });
      else void insert(own, at, false);
    },
    [editable, projectId, push, insert],
  );

  React.useEffect(() => {
    if (!handle || !editable || !onReady) return;
    onReady({ handle, add });
    return () => onReady(null);
  }, [handle, editable, add, onReady]);

  const changed = React.useCallback(
    (next: ScriptBlock[]) => {
      // A new list each time, or the views would not see that it changed.
      setBlocks([...next]);
      onDocumentChange?.(next);
    },
    [onDocumentChange],
  );
  const status = React.useCallback(
    (next: LiveStatus) => {
      setLive(next);
      onStatusChange?.(next);
    },
    [onStatusChange],
  );

  const link = (blockId: string, item: Media) => {
    if (item.type !== "file") return;
    const shot = find(blocks, blockId);
    const ids = new Set(fileIdsOf(shot?.props.projectFileIds));
    ids.add(item.fileId);
    handle?.setProps(blockId, { projectFileIds: [...ids].slice(0, 20).join(",") });
  };
  const pick = editable && projectId ? (kind: PickKind, blockId?: string) => setPicking({ kind, blockId }) : undefined;
  const canType = editable && (live === "live" || live === "offline");

  return (
    <ReferencesProvider blocks={blocks}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <SegmentedControl aria-label="View of the script" options={VIEWS} value={view} onChange={setView} />
          <RunningTimeLine blocks={blocks} target={targetSeconds} />
          {pick && canType && view === "document" ? (
            <div className="ml-auto flex items-center gap-1">
              <span className="text-caption text-fg-muted">Add</span>
              {(["video", "image", "file"] as const).map((kind) => (
                <Button key={kind} flat size="sm" variant="ghost" onClick={() => pick(kind)}>
                  {kind === "video" ? "Video" : kind === "image" ? "Picture" : "File"}
                </Button>
              ))}
            </div>
          ) : null}
        </div>
        {/* Kept while another view shows, or the live connection would be made again. */}
        <div className={view === "document" ? undefined : "hidden"}>
          <LazyScriptEditor
            flat
            scriptId={scriptId}
            editable={editable}
            userName={userName}
            realtimeWsOrigin={getRealtimeWsOrigin()}
            startWith={startWith}
            onStatusChange={status}
            onSelectedBlockChange={onSelectedBlockChange}
            onDocumentChange={changed}
            onReady={setHandle}
            onDropMedia={projectId ? add : undefined}
            onPick={pick}
          />
        </div>
        {view === "columns" ? <TwoColumns blocks={blocks} /> : null}
        {view === "shots" ? (
          <ShotList
            blocks={blocks}
            title={title}
            editable={canType}
            onDone={(blockId, isDone) => handle?.setProps(blockId, { isDone })}
            onLink={pick ? (blockId) => pick("footage", blockId) : undefined}
          />
        ) : null}
      </div>
      {picking && projectId ? (
        <MediaPicker
          projectId={projectId}
          kind={picking.kind}
          onClose={() => setPicking(null)}
          onPick={(item) => (picking.blockId ? link(picking.blockId, item) : add([item]))}
        />
      ) : null}
      {asking ? (
        <Dialog open onOpenChange={(open) => (open ? undefined : setAsking(null))}>
          <DialogContent flat title="Add a text note" description="Pasted text is part of the script, so the client will read it in a version you show them. A linked file stays with the team.">
            <div className="flex flex-wrap justify-end gap-2">
              <Button flat onClick={() => setAsking(null)}>
                Cancel
              </Button>
              {([false, true] as const).map((isPasted) => (
                <Button
                  key={String(isPasted)}
                  flat
                  variant={isPasted ? "secondary" : "primary"}
                  onClick={() => {
                    setAsking(null);
                    void insert(asking.items, asking.at, isPasted);
                  }}
                >
                  {isPasted ? "Paste its text" : "Link the file"}
                </Button>
              ))}
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </ReferencesProvider>
  );
}

function find(blocks: readonly ScriptBlock[], id: string): ScriptBlock | undefined {
  for (const block of blocks) {
    const found = block.id === id ? block : find(block.children, id);
    if (found) return found;
  }
  return undefined;
}
