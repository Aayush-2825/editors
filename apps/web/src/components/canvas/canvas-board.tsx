"use client";

import * as React from "react";
import {
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useReactFlowStoreApi,
  useViewportStore,
  type Edge,
  type Node,
  type NodeProps,
  type OnNodesChange,
} from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import "./canvas-board.css";
import { MaximizeIcon, MinusIcon, PlusIcon } from "lucide-react";
import { IconButton, Toolbar, ToolbarItem } from "@/components/ui";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { CanvasCard } from "./canvas-card";
import { isFlat, isOnScreen, type Screen } from "./level-of-detail";
import { ARROWS, isArrow, itemName, neighbour, readingOrder } from "./navigation";
import { usePlayer } from "./player";
import type { CanvasEdge, CanvasItem, CanvasMove } from "./types";

/** How far Shift and an arrow move an item. */
const STEP = 16;
const START = { x: 24, y: 24, zoom: 1 };

type ItemNode = Node<{ item: CanvasItem }, "item">;

/**
 * With its size and the two ends of its arrows, so that the library draws the right ones the
 * first time: without them it puts every item on the page once, to measure it.
 */
function toNode(item: CanvasItem): ItemNode {
  const { id, x, y, width, height } = item;
  const end = { y: height / 2, width: 1, height: 1 };
  return {
    id,
    type: "item",
    position: { x, y },
    width,
    height,
    data: { item },
    handles: [
      { ...end, type: "target", position: Position.Left, x: 0 },
      { ...end, type: "source", position: Position.Right, x: width - 1 },
    ],
    ariaLabel: itemName(item),
    domAttributes: { "aria-roledescription": "canvas item" },
  };
}

const toEdge = ({ id, from, to, style }: CanvasEdge): Edge => ({
  id,
  source: from,
  target: to,
  markerEnd: style === "arrow" ? { type: MarkerType.ArrowClosed, color: "var(--border-control)" } : undefined,
  interactionWidth: 0,
});

interface BoardParts {
  flat: boolean;
  /** Tells the board that an item is on the page, and returns what tells it that it goes. */
  arrive: (id: string, node: HTMLElement) => () => void;
}
const BoardContext = React.createContext<BoardParts>({ flat: false, arrive: () => () => {} });

function ItemNodeView({ id, data }: NodeProps<ItemNode>) {
  const { flat, arrive } = React.useContext(BoardContext);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const node = ref.current?.closest<HTMLElement>("[data-id]");
    return node ? arrive(id, node) : undefined;
  }, [id, arrive]);
  // A click makes the item the one the keys go on from: the button that was clicked may be gone.
  // One in the player does not come here: see `onKeyDown` in player.tsx.
  const onClick = () => ref.current?.closest<HTMLElement>("[data-id]")?.focus({ preventScroll: true });
  return (
    // The library turns the pointer off in cards that cannot be moved; Play is there all the same.
    <div ref={ref} onClick={onClick} className="pointer-events-auto size-full">
      <CanvasCard item={data.item} flat={flat} />
      {/* The ends of the arrows. Not to be seen, but the library looks for them on the page. */}
      <Handle type="target" position={Position.Left} isConnectable={false} className="invisible" />
      <Handle type="source" position={Position.Right} isConnectable={false} className="invisible" />
    </div>
  );
}
const nodeTypes = { item: ItemNodeView };

export interface CanvasBoardProps {
  items: readonly CanvasItem[];
  edges: readonly CanvasEdge[];
  /** Absent: the board is only to look at. Called when an item is dropped, not on the way. */
  onMove?: (moves: CanvasMove[]) => void;
  /** Leaves out what is off the screen. The spike turns it off to measure what it brings. */
  onlyVisible?: boolean;
  /** At the end of the toolbar. */
  tools?: React.ReactNode;
}

export default function CanvasBoard(props: CanvasBoardProps) {
  return (
    <ReactFlowProvider>
      <Board {...props} />
    </ReactFlowProvider>
  );
}

function Board({ items, edges, onMove, onlyVisible = true, tools }: CanvasBoardProps) {
  const inOrder = React.useMemo(() => readingOrder(items), [items]);
  const flowEdges = React.useMemo(() => edges.map(toEdge), [edges]);

  // The library is told where an item is while it is dragged; the owner of the items, on the drop.
  const [nodes, setNodes] = React.useState(() => inOrder.map(toNode));
  const [shown, setShown] = React.useState(inOrder);
  if (shown !== inOrder) {
    setShown(inOrder);
    const before = new Map(nodes.map((node) => [node.id, node]));
    setNodes(
      inOrder.map((item) => {
        const node = before.get(item.id);
        return node?.data.item === item && node.position.x === item.x && node.position.y === item.y ? node : toNode(item);
      }),
    );
  }
  const onNodesChange = React.useCallback<OnNodesChange<ItemNode>>((changes) => {
    // Sizes are ours, so a card that comes on the screen changes nothing here.
    const moved = new Map(changes.getByType("position").map((change) => [change.id, change]));
    if (moved.size === 0) return;
    setNodes((now) =>
      now.map((node) => {
        const change = moved.get(node.id);
        return change ? { ...node, position: change.position ?? node.position, dragging: change.dragging } : node;
      }),
    );
  }, []);

  const root = React.useRef<HTMLDivElement>(null);
  const toolbar = React.useRef<HTMLDivElement>(null);
  const [said, setSaid] = React.useState("");
  const { zoomIn, zoomOut, fitBounds, getNodesBounds, setCenter } = useReactFlow();
  const { viewportStore } = useReactFlowStoreApi();
  const { activeId, play, stop } = usePlayer();

  /** The item that has, or last had, the focus. */
  const current = React.useRef<string | null>(null);
  /** The item that gets the focus as soon as it is on the page. */
  const awaited = React.useRef<string | null>(null);

  const arrive = React.useCallback((id: string, node: HTMLElement) => {
    if (awaited.current === id && root.current?.contains(document.activeElement)) node.focus({ preventScroll: true });
    if (awaited.current === id) awaited.current = null;
    return () => {
      // It leaves the page with the focus, which would start again at the top of the document.
      if (!node.contains(document.activeElement)) return;
      awaited.current ??= id;
      root.current?.focus({ preventScroll: true });
    };
  }, []);

  const goTo = (item: CanvasItem) => {
    const { transform, width, height } = viewportStore.getState();
    const [left, top, zoom] = transform;
    const isWhole =
      item.x * zoom + left >= 0 && item.y * zoom + top >= 0 && (item.x + item.width) * zoom + left <= width && (item.y + item.height) * zoom + top <= height;
    current.current = item.id;
    awaited.current = item.id;
    if (!isWhole) void setCenter(item.x + item.width / 2, item.y + item.height / 2, { zoom });
    const node = root.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(item.id)}"]`);
    if (!node) return;
    awaited.current = null;
    node.focus({ preventScroll: true });
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement;
    const holder = target.closest<HTMLElement>(".react-flow__node");
    // What is inside an item has its own keys.
    if (target !== (holder ?? root.current)) return;

    const at = inOrder.findIndex((item) => item.id === holder?.dataset.id);
    const item = inOrder[at];
    const go = (to: CanvasItem | undefined) => {
      event.preventDefault();
      if (to) goTo(to);
    };
    if (!item) {
      const screen: Screen = viewportStore.getState();
      const isStart = (event.key === "Tab" && !event.shiftKey) || isArrow(event.key) || event.key === "Home";
      if (event.key === "End") go(inOrder.at(-1));
      else if (isStart && inOrder.length > 0) {
        go(inOrder.find(({ id }) => id === current.current) ?? inOrder.find((one) => isOnScreen(one, screen)) ?? inOrder[0]);
      }
      return;
    }
    if (isArrow(event.key)) {
      if (!event.shiftKey) return go(neighbour(inOrder, item.id, event.key));
      event.preventDefault();
      if (!onMove) return;
      const { x, y, word } = ARROWS[event.key];
      onMove([{ id: item.id, x: item.x + x * STEP, y: item.y + y * STEP }]);
      setSaid(`${item.view?.title ?? itemName(item)} moved ${word}, to ${item.x + x * STEP}, ${item.y + y * STEP}`);
    } else if (event.key === "Home") go(inOrder[0]);
    else if (event.key === "End") go(inOrder.at(-1));
    else if (event.key === "Tab") {
      // The controls of a playing video come next, and after the last item, what is behind the board.
      const to = inOrder[at + (event.shiftKey ? -1 : 1)];
      if (to && (event.shiftKey || activeId !== item.id)) go(to);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (activeId === item.id) stop();
      else if (item.view?.playable) play({ id: item.id, title: item.view.title });
    } else if (event.key === "Escape") {
      event.preventDefault();
      if (activeId === item.id) stop();
      else toolbar.current?.querySelector<HTMLElement>("button")?.focus();
    }
  };

  const hintId = React.useId();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Toolbar ref={toolbar} aria-label="Canvas" className="border-b border-subtle px-4 py-1">
        <ToolbarItem>
          <IconButton label="Zoom out" icon={<MinusIcon strokeWidth={ICON_STROKE} />} onClick={() => void zoomOut()} className="min-h-11 min-w-11" />
        </ToolbarItem>
        <ToolbarItem>
          <IconButton label="Zoom in" icon={<PlusIcon strokeWidth={ICON_STROKE} />} onClick={() => void zoomIn()} className="min-h-11 min-w-11" />
        </ToolbarItem>
        <ToolbarItem>
          <IconButton label="Show everything" icon={<MaximizeIcon strokeWidth={ICON_STROKE} />} onClick={() => void fitBounds(getNodesBounds(nodes))} className="min-h-11 min-w-11" />
        </ToolbarItem>
        {tools}
      </Toolbar>
      <p id={hintId} className="sr-only">
        Arrow keys go to the next item. Enter plays a video.{onMove ? " Shift and an arrow key move the item." : ""} Escape leaves the canvas.
      </p>
      <p role="status" className="sr-only">
        {said}
      </p>
      <Detail items={inOrder} arrive={arrive}>
        <ReactFlow
          ref={root}
          tabIndex={0}
          aria-label={`Canvas, ${items.length} items`}
          aria-describedby={hintId}
          className="canvas-board"
          onKeyDown={onKeyDown}
          onFocus={(event) => {
            const holder = event.target.closest<HTMLElement>("[data-id]");
            const id = holder?.dataset.id;
            if (!id) return;
            // Pressing Play gives it the focus, and when that was the start of a drag no click follows.
            if (event.target !== holder) return holder.focus({ preventScroll: true });
            current.current = id;
            // Whatever was waited for, the person is here now.
            awaited.current = null;
          }}
          nodes={nodes}
          edges={flowEdges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onNodeDragStop={(_event, _node, dropped) => onMove?.(dropped.map(({ id, position }) => ({ id, ...position })))}
          defaultViewport={START}
          minZoom={0.05}
          maxZoom={2}
          onlyRenderVisibleElements={onlyVisible}
          nodesDraggable={Boolean(onMove)}
          nodesConnectable={false}
          elementsSelectable={false}
          edgesFocusable={false}
          // Ours are above: the library's arrows move an item and do not go to the next one.
          disableKeyboardA11y
          deleteKeyCode={null}
          selectionKeyCode={null}
          multiSelectionKeyCode={null}
          panActivationKeyCode={null}
          zoomOnDoubleClick={false}
          // Two fingers move the board and a pinch, or Ctrl and the wheel, zooms it.
          panOnScroll
        />
      </Detail>
    </div>
  );
}

/** Alone in listening to the board as it moves, so that the rest renders only when the detail changes. */
function Detail({ items, arrive, children }: { items: readonly CanvasItem[]; arrive: BoardParts["arrive"]; children: React.ReactNode }) {
  const wasFlat = React.useRef(false);
  const flat = useViewportStore((screen) => isFlat({ items, wasFlat: wasFlat.current, transform: screen.transform, width: screen.width, height: screen.height }));
  React.useLayoutEffect(() => {
    wasFlat.current = flat;
  }, [flat]);
  const parts = React.useMemo(() => ({ flat, arrive }), [flat, arrive]);
  return <BoardContext.Provider value={parts}>{children}</BoardContext.Provider>;
}
