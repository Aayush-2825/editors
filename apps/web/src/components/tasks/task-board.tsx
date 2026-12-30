"use client";

import * as React from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DroppableContainer,
  type KeyboardCoordinateGetter,
} from "@dnd-kit/core";
import { GripVerticalIcon, LockIcon, PlusIcon } from "lucide-react";
import { Button, IconButton, Initial, SectionHeader, StatusLabel } from "@/components/ui";
import type { WorkspaceTaskRow } from "@/lib/api-client";
import { cn } from "@/lib/cn";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { locked, offers } from "@/lib/perm";
import { REVIEW_STATUS } from "@/lib/review-status";
import type { Board, BoardTask, Lane } from "./board-api";
import { findCard, ownSlot, placeOf, slotAbove, slotAtEnd, slotUnder, step, type Place, type Slot } from "./board-places";
import { isReopening, refusalOf } from "./board-rules";
import { PRIORITIES } from "./new-task-dialog";
import { CodecIcon } from "@/components/icons/codec-icons";

/** A press that moves less than this is a click. */
const MOVED = { activationConstraint: { distance: 6 } };
const KEYS = { start: ["Space", "Enter"], end: ["Space", "Enter"], cancel: ["Escape", "Tab"] };
const HOW = {
  draggable:
    "Press Space to pick the card up, the arrow keys to move it in its lane or to the lane beside, Space to put it down and Escape to put it back.",
};

const PRIORITY = Object.fromEntries(PRIORITIES.map(({ value, label }) => [value, label]));
const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

const slotsOf = (containers: readonly DroppableContainer[]): Slot[] =>
  containers.map(({ id, data }) => ({ id: String(id), lane: data.current?.lane as number, index: data.current?.index as number }));

export interface TaskBoardProps {
  board: Board;
  selectedTaskId: string | null;
  /** The card whose move the server has not answered yet. */
  movingId: string | null;
  /** The card that is being moved or asked about: the focus comes back to it when that is over. */
  awayId: string | null;
  /** Why no card can be moved in a workspace that is read-only. */
  readOnly: string;
  showProjectName: boolean;
  onSelectTask: (task: WorkspaceTaskRow) => void;
  onMove: (task: WorkspaceTaskRow, place: Place) => void;
  /** The lane whose next page is on its way. */
  readingId: string | null;
  onLoadMore: (statusId: string) => void;
  /** Left out for someone who may not make a task here. */
  onAddInColumn?: (statusId: string) => void;
}

/**
 * The lanes of the workflow. A line shows where a held card would land; the card itself
 * stays where it is until the server has agreed and the board is read again.
 */
export function TaskBoard({ board, movingId, awayId, onMove, ...shown }: TaskBoardProps) {
  const [heldId, setHeldId] = React.useState<string | null>(null);
  /** Where the arrows have led; the mouse has its own way of finding a place. */
  const reached = React.useRef<string | null>(null);
  const lanes = useFocusOnMoved(awayId);
  const held = heldId === null ? undefined : findCard(board, heldId);

  const lead: KeyboardCoordinateGetter = (event, { context: { droppableContainers, droppableRects } }) => {
    const next = step(slotsOf(droppableContainers.getEnabled()), reached.current, event.code);
    if (next === null) return undefined;
    event.preventDefault();
    reached.current = next;
    const rect = droppableRects.get(next);
    return rect ? { x: rect.left, y: rect.top } : undefined;
  };
  const sensors = useSensors(
    useSensor(MouseSensor, MOVED),
    useSensor(TouchSensor, MOVED),
    useSensor(KeyboardSensor, { coordinateGetter: lead, keyboardCodes: KEYS, scrollBehavior: "auto" }),
  );
  const find: CollisionDetection = ({ droppableContainers, droppableRects, pointerCoordinates }) => {
    const id = pointerCoordinates
      ? slotUnder(
          slotsOf(droppableContainers).flatMap((slot) => {
            const rect = droppableRects.get(slot.id);
            return rect ? [{ ...slot, rect }] : [];
          }),
          pointerCoordinates,
        )
      : reached.current;
    return id === null ? [] : [{ id }];
  };

  /** Null for its own place, too. */
  const newPlace = (task: WorkspaceTaskRow, slotId: string | undefined) =>
    slotId === undefined || slotId === ownSlot(board, task) ? null : placeOf(board, task.id, slotId);
  const say = (task: WorkspaceTaskRow, slotId: string) => {
    const place = placeOf(board, task.id, slotId);
    if (!place) return "";
    const total = board.columns[place.status.id]!.totalCount + (place.status.id === task.statusId ? 0 : 1);
    // The first place under a card that is picked up is its own, and takes the word from the start.
    const holding = slotId === ownSlot(board, task) ? `Holding ${task.title}. ` : "";
    const refusal = refusalOf(task, place.status);
    return `${holding}${place.status.label}, ${place.index + 1} of ${total}.${refusal ? ` ${refusal.lane}` : ""}`;
  };
  const announcements: Announcements = {
    onDragStart: ({ active }) => {
      const task = findCard(board, String(active.id));
      return task && say(task, ownSlot(board, task));
    },
    onDragOver: ({ active, over }) => {
      const task = findCard(board, String(active.id));
      return task && over ? say(task, String(over.id)) : undefined;
    },
    onDragEnd: ({ active, over }) => {
      const task = findCard(board, String(active.id));
      if (!task) return undefined;
      const place = newPlace(task, over ? String(over.id) : undefined);
      if (!place || refusalOf(task, place.status)) return `${task.title} was put back.`;
      // Not moving yet: a dialog opens to ask why, and says so once it has the answer.
      return isReopening(task, place.status) ? undefined : `Moving ${task.title} to ${place.status.label}.`;
    },
    onDragCancel: ({ active }) => {
      const task = findCard(board, String(active.id));
      return task && `${task.title} was put back.`;
    },
  };

  return (
    <DndContext
      id="task-board"
      sensors={sensors}
      collisionDetection={find}
      accessibility={{ announcements, screenReaderInstructions: HOW }}
      onDragStart={({ active }) => {
        const task = findCard(board, String(active.id));
        reached.current = task ? ownSlot(board, task) : null;
        setHeldId(String(active.id));
      }}
      onDragCancel={() => setHeldId(null)}
      onDragEnd={({ active, over }) => {
        setHeldId(null);
        const task = findCard(board, String(active.id));
        const place = task && newPlace(task, over ? String(over.id) : undefined);
        if (place) onMove(task, place);
      }}
    >
      <div ref={lanes} className="flex w-full min-w-0 overflow-x-auto pb-4">
        {board.statuses.map((status, index) => {
          const lane = board.columns[status.id];
          return lane ? (
            <TaskLane key={status.id} {...shown} lane={lane} at={index} status={status} held={held} movingId={movingId} />
          ) : null;
        })}
      </div>
      {/* No flight back: the card has not left its place. */}
      <DragOverlay dropAnimation={null}>
        {held ? (
          <p className="truncate rounded-control border border-frame layer-floating px-2 py-3 text-body-sm font-semibold text-fg-strong">
            {held.title}
          </p>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

/** A card that went to another lane is a new element there: the focus that was on its handle goes with it. */
function useFocusOnMoved(awayId: string | null) {
  const board = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (awayId === null) return;
    const lanes = board.current;
    // Once the move is over, and the board shows it.
    return () => {
      // Whoever went on to something else in the meantime keeps it.
      if (document.activeElement !== document.body) return;
      const handles = lanes?.querySelectorAll<HTMLElement>("[data-move]") ?? [];
      [...handles].find((handle) => handle.dataset.move === awayId)?.focus();
    };
  }, [awayId]);
  return board;
}

interface LaneProps extends Omit<TaskBoardProps, "board" | "awayId" | "onMove"> {
  lane: Lane;
  /** Which lane it is, from the left. */
  at: number;
  status: Board["statuses"][number];
  held: WorkspaceTaskRow | undefined;
}

function TaskLane({ lane, at, status, held, onAddInColumn, selectedTaskId, readingId, onLoadMore, ...card }: LaneProps) {
  const headingId = React.useId();
  const others = lane.tasks.filter((task) => task.id !== held?.id);
  const refusal = held && refusalOf(held, status);
  return (
    <section aria-labelledby={headingId} className="flex w-72 shrink-0 flex-col border-r border-subtle last:border-r-0">
      <div className="border-b border-subtle bg-chrome px-3 py-1">
      <SectionHeader
        id={headingId}
        title={status.label}
        count={lane.totalCount}
        trailing={
          onAddInColumn ? (
            <IconButton
              label={`Add task to ${status.label}`}
              icon={<PlusIcon strokeWidth={ICON_STROKE} />}
              onClick={() => onAddInColumn(status.id)}
            />
          ) : undefined
        }
      />
      </div>
      {/* The line is there without words too, so that no card moves when one is picked up. */}
      <p className="min-h-6 px-3 py-1 text-caption text-fg-muted">
        {refusal ? (
          <span data-testid="lane-refusal" className="flex items-center gap-1 text-fg-secondary">
            <LockIcon aria-hidden="true" strokeWidth={ICON_STROKE} className="size-3.5 shrink-0" />
            {refusal.lane}
          </span>
        ) : lane.tasks.length === 0 ? (
          "No tasks"
        ) : null}
      </p>
      <ul aria-label={status.label} className="divide-y divide-subtle border-b border-subtle empty:hidden">
        {lane.tasks.map((task) => (
          <TaskItem
            key={task.id}
            {...card}
            task={task}
            slot={{ lane: at, index: others.indexOf(task) }}
            isHeld={task.id === held?.id}
            isSelected={task.id === selectedTaskId}
          />
        ))}
      </ul>
      <LaneEnd statusId={status.id} slot={{ lane: at, index: others.length }}>
        {lane.hasMore ? (
          <Button
            flat
            size="sm"
            variant="ghost"
            aria-label={`Load more in ${status.label}`}
            loading={readingId === status.id}
            onClick={() => onLoadMore(status.id)}
          >
            Load more
          </Button>
        ) : null}
      </LaneEnd>
    </section>
  );
}

/** Where a held card would land. */
const LandingLine = () => <span aria-hidden="true" className="absolute inset-x-0 -top-px h-0.5 bg-accent-text" />;

/** The rest of the lane, under its last card. */
function LaneEnd({ statusId, slot, children }: { statusId: string; slot: Omit<Slot, "id">; children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: slotAtEnd(statusId), data: slot });
  return (
    <div ref={setNodeRef} className="relative min-h-11 flex-1">
      {isOver ? <LandingLine /> : null}
      {children}
    </div>
  );
}

function Videos({ count, latest }: NonNullable<BoardTask["deliverables"]>) {
  const status = latest && REVIEW_STATUS[latest.reviewStatus];
  return (
    <span className="flex max-w-full flex-wrap items-center gap-x-3 gap-y-1">
      <span className="tabular-nums">{count === 1 ? "1 video" : `${count} videos`}</span>
      {latest ? <span className="font-mono">v{latest.versionNumber}</span> : null}
      {status ? <StatusLabel status={status.tone} label={status.label} className="text-caption" /> : null}
      {latest?.isClientVisible ? (
        <span className="flex items-center gap-1">
          <CodecIcon name="client-visible" className="size-4.5" />
          Client can see
        </span>
      ) : null}
    </span>
  );
}

interface TaskItemProps extends Pick<TaskBoardProps, "movingId" | "readOnly" | "showProjectName" | "onSelectTask"> {
  task: BoardTask;
  slot: Omit<Slot, "id">;
  isHeld: boolean;
  isSelected: boolean;
}

function TaskItem({ task, slot, isHeld, isSelected, movingId, readOnly, showProjectName, onSelectTask }: TaskItemProps) {
  const isLocked = locked(task._perm, "update");
  const canMove = offers(task._perm, "update") && !isLocked;
  // One move at a time: the places of the others are not known until the board is read again.
  const { attributes, listeners, setNodeRef, setActivatorNodeRef } = useDraggable({
    id: task.id,
    disabled: !canMove || movingId !== null,
  });
  const { setNodeRef: setSlotRef, isOver } = useDroppable({ id: slotAbove(task.id), data: slot, disabled: isHeld });
  const { onMouseDown, ...byHandle } = listeners ?? {};
  return (
    <li
      ref={(element) => {
        setNodeRef(element);
        setSlotRef(element);
      }}
      // The mouse takes the card anywhere; a finger scrolls there, so it takes the handle.
      onMouseDown={onMouseDown as React.MouseEventHandler | undefined}
      className={cn(
        "relative flex items-start",
        isSelected
          ? "bg-selected before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-accent-text"
          : "hover:bg-raised",
      )}
    >
      {isOver ? <LandingLine /> : null}
      <button
        type="button"
        aria-current={isSelected || undefined}
        onClick={() => onSelectTask(task)}
        className="flex min-h-11 min-w-0 flex-1 flex-col justify-center gap-1 px-3 py-3 text-left text-caption text-fg-muted -outline-offset-2"
      >
        <span className={cn("line-clamp-2 text-body-sm font-semibold", isHeld ? "text-fg-muted" : "text-fg-primary")}>{task.title}</span>
        {showProjectName ? <span className="max-w-full truncate">{task.projectName}</span> : null}
        <span className="flex max-w-full flex-wrap items-center gap-x-3 gap-y-1">
          <span>{PRIORITY[task.priority]}</span>
          {task.dueAt ? <span className="tabular-nums">Due {day(task.dueAt)}</span> : null}
          {task.assigneeName ? (
            <span className="inline-flex min-w-0 items-center gap-1">
              <Initial name={task.assigneeName} />
              <span className="truncate">{task.assigneeName}</span>
            </span>
          ) : null}
        </span>
        {task.deliverables?.count ? <Videos {...task.deliverables} /> : null}
      </button>
      {canMove || isLocked ? (
        <IconButton
          {...(isLocked ? {} : attributes)}
          {...byHandle}
          ref={setActivatorNodeRef}
          data-move={task.id}
          label={`Move ${task.title}`}
          icon={<GripVerticalIcon strokeWidth={ICON_STROKE} />}
          loading={movingId === task.id}
          disabledReason={isLocked ? readOnly : undefined}
          className="mt-1 touch-none"
        />
      ) : null}
    </li>
  );
}
