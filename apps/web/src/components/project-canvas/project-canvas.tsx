"use client";

/**
 * The `Canvas` view of a project (CANVAS-MODE-PLAN §11, §12): the team's board, with one drawer
 * at its right for adding from the project, one card, or the comments. Loaded only when the view
 * is opened.
 */
import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CANVAS_ITEM_LIMIT } from "@repo/shared";
import { PublicationNotes } from "@/components/canvas-outside/publication-notes";
import { CanvasView } from "@/components/canvas/canvas-view";
import { Button } from "@/components/ui/button";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { ErrorState } from "@/components/ui/error-state";
import { SidePanel } from "@/components/ui/side-panel";
import { SkeletonRows } from "@/components/ui/skeleton";
import { Toolbar, ToolbarItem } from "@/components/ui/toolbar";
import { api } from "@/lib/api-client";
import { rawPlayback, versionPlaylist } from "@/lib/playback";
import { errorCopy } from "@/lib/reason-copy";
import { useMinWidth } from "@/lib/use-min-width";
import { AddPanel } from "./add-panel";
import { DRAG_TYPE, readDragged, refKey, toReference } from "./cards";
import { CanvasNotes, ItemPanel } from "./item-panel";
import { PublishDialog } from "./publish-dialog";
import { useCanvas } from "./use-canvas";
import { useCanvasRoom } from "./use-canvas-room";

const FULL = "This canvas holds 2,000 cards, which is the most. Remove some to add more.";
type Panel = { name: "add" } | { name: "comments" } | { name: "item"; id: string };

function Tool({ children, onClick, inert, pressed }: { children: string; onClick: () => void; inert?: boolean; pressed?: boolean }) {
  return (
    <ToolbarItem>
      <Button flat variant="ghost" className="min-h-11" inert={inert} aria-pressed={pressed} onClick={onClick}>
        {children}
      </Button>
    </ToolbarItem>
  );
}

export default function ProjectCanvas({ projectId }: { projectId: string }) {
  const client = useQueryClient();
  const isWide = useMinWidth(1280);
  const canvas = useCanvas(projectId);
  const [panel, setPanel] = React.useState<Panel | null>(null);
  const [publishing, setPublishing] = React.useState(false);
  const centre = React.useRef<() => { x: number; y: number }>(null);
  const [kept] = React.useState(() => new Map<string, unknown>());
  const people = useCanvasRoom(projectId, canvas.sync);
  const { board, items, edges } = canvas;

  if (board.error && !board.data) return <ErrorState flat message={errorCopy(board.error, "Could not load the canvas.")} onRetry={() => void board.refetch()} />;
  if (!board.data) return <SkeletonRows />;

  const actions = new Set(board.data._perm.actions);
  const mayEdit = actions.has("update");
  const full = items.length >= CANVAS_ITEM_LIMIT ? FULL : undefined;
  // The list has no middle: what is added goes after the last card.
  const middle = () => {
    const at = centre.current?.();
    if (at) return { x: at.x - 120, y: at.y - 92 };
    return { x: Math.max(0, ...items.map((item) => item.x + item.width + 32)), y: 0 };
  };
  const add = (spec: Parameters<typeof canvas.add>[0][number], at = middle()) => {
    if (!full) void canvas.add([spec], at);
  };

  const requestPlayback = async (id: string) => {
    const wire = board.data.items.find((item) => item.id === id);
    const ref = wire && toReference(wire);
    if (!ref) throw new Error("Nothing to play.");
    if (ref.kind === "project_file") return rawPlayback(projectId, ref.id);
    const resolved = canvas.resolved.data?.get(refKey(ref));
    const fresh = resolved ?? (await api.resolveReferences([ref])).items[0];
    if (!fresh?.available || fresh.kind !== "deliverable" || !fresh.view.version) throw new Error("Nothing to play.");
    return versionPlaylist(fresh.view.version.id);
  };

  const open = panel?.name === "item" ? board.data.items.find((item) => item.id === panel.id) : undefined;
  const shown = open && items.find((item) => item.id === open.id);
  const title = panel?.name === "add" ? "Add from project" : panel?.name === "comments" ? "Canvas comments" : "Card";
  const body =
    panel?.name === "add" ? (
      <AddPanel projectId={projectId} full={full} onAdd={(spec) => add(spec)} />
    ) : panel?.name === "comments" ? (
      <div className="flex flex-col gap-4">
        <CanvasNotes
          projectId={projectId}
          itemId={null}
          mayWrite={actions.has("comment_internal")}
          kept={kept}
          cardName={(id) => {
            const card = items.find((item) => item.id === id);
            if (!card?.view) return undefined;
            return card.view.title || card.view.text?.slice(0, 40);
          }}
        />
        {board.data.canvas?.publication ? (
          <div className="flex flex-col gap-2 border-t border-subtle pt-3">
            <h3 className="text-body-sm font-semibold text-fg-strong">From the client</h3>
            <p className="text-body-sm text-status-attention-fg">A reply here is seen by the client.</p>
            <PublicationNotes publicationId={board.data.canvas.publication.id} card={null} mayWrite repliesOnly />
          </div>
        ) : null}
      </div>
    ) : open && shown ? (
      <ItemPanel
        projectId={projectId}
        wire={open}
        item={shown}
        mayEdit={mayEdit}
        mayComment={actions.has("comment_internal")}
        onSaveNote={(text, over) => canvas.saveNote(open.id, text, over)}
        kept={kept}
      />
    ) : (
      <p className="text-body-sm text-fg-muted">This card is not on the canvas any more.</p>
    );

  const toggle = (name: "add" | "comments") => setPanel((now) => (now?.name === name ? null : { name }));
  const tools = (
    <>
      {mayEdit ? (
        <>
          <Tool pressed={panel?.name === "add"} onClick={() => toggle("add")}>
            Add from project
          </Tool>
          <Tool
            inert={Boolean(full)}
            onClick={() => {
              if (!full) void canvas.add([{ kind: "note", noteText: "New note" }], middle()).then((made) => made?.[0] && setPanel({ name: "item", id: made[0].id }));
            }}
          >
            Add note
          </Tool>
          <Tool inert={!canvas.canUndo} onClick={canvas.undo}>
            Undo
          </Tool>
        </>
      ) : null}
      <Tool pressed={panel?.name === "comments"} onClick={() => toggle("comments")}>
        Comments
      </Tool>
      {actions.has("publish_version") ? <Tool onClick={() => setPublishing(true)}>Client preview</Tool> : null}
    </>
  );
  const publication = board.data.canvas?.publication ?? null;

  return (
    <div className="flex min-w-0 flex-col" style={{ height: "75dvh", minHeight: 480 }}>
      {people.length > 0 ? <p className="px-4 py-1 text-caption text-fg-muted">{`On this canvas: ${people.map((person) => person.name).join(", ")}`}</p> : null}
      {full ? <p className="px-4 py-1 text-body-sm text-status-attention-fg">{full}</p> : null}
      {publication ? (
        <p className="px-4 py-1 text-caption text-fg-muted">{`Published to the client ${new Date(publication.publishedAt).toLocaleDateString([], { dateStyle: "medium" })}.`}</p>
      ) : null}
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          {items.length === 0 ? (
            <>
              {/* Undo, the comments and the client's copy are still there with no card left. */}
              <Toolbar aria-label="Canvas" className="border-b border-subtle px-4 py-1">
                {tools}
              </Toolbar>
              <p className="p-4 text-body-sm text-fg-secondary">Nothing on the canvas yet.</p>
            </>
          ) : (
            <CanvasView
              items={items}
              edges={edges}
              requestPlayback={requestPlayback}
              centreRef={centre}
              tools={tools}
              onOpen={(id) => setPanel({ name: "item", id })}
              onFocusItem={(id) => setPanel((now) => (now?.name === "item" ? { name: "item", id } : now))}
              onMove={mayEdit ? canvas.move : undefined}
              onRemove={mayEdit ? canvas.remove : undefined}
              onConnect={mayEdit ? canvas.connect : undefined}
              onDropAt={
                mayEdit
                  ? (data, at) => {
                      const spec = readDragged(data.getData(DRAG_TYPE));
                      if (spec) add(spec, at);
                    }
                  : undefined
              }
            />
          )}
        </div>
        {panel && isWide ? (
          <SidePanel title={title} onClose={() => setPanel(null)}>
            {body}
          </SidePanel>
        ) : null}
      </div>
      {panel && !isWide ? (
        <Drawer open onOpenChange={(next) => !next && setPanel(null)}>
          <DrawerContent title={title}>{body}</DrawerContent>
        </Drawer>
      ) : null}
      {publishing ? (
        <PublishDialog
          projectId={projectId}
          publication={publication}
          mayShare={actions.has("share_link_create")}
          onClose={() => setPublishing(false)}
          onChanged={() => void client.invalidateQueries({ queryKey: ["canvas", projectId] })}
        />
      ) : null}
    </div>
  );
}
