"use client";

/**
 * The team's board and the changes to it. Changes go one after another, each with the version
 * the one before left, and each can be taken back (the last fifty, while the page is open).
 */
import * as React from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CanvasItemWire, Reference } from "@repo/shared";
import type { CanvasMove } from "@/components/canvas/types";
import { useToast } from "@/components/ui/toast";
import { canvasApi } from "@/lib/canvas-api";
import type { CanvasBoardData } from "@/lib/canvas-wire";
import { errorCopy } from "@/lib/reason-copy";
import { onReturn } from "@/lib/refetch-on-return";
import { cardSize, freeSpot, refKey, resolveAll, toCanvasItem, toReference, type CardSpec } from "./cards";

export const MOVED_MESSAGE = "Someone moved this. Showing where it is now.";
const UNDO_STEPS = 50;

type Step = () => Promise<void>;

export function useCanvas(projectId: string) {
  const client = useQueryClient();
  const { push } = useToast();
  const key = React.useMemo(() => ["canvas", projectId], [projectId]);
  const board = useQuery({ queryKey: key, queryFn: () => canvasApi.get(projectId), ...onReturn });

  const refs = React.useMemo(() => {
    const unique = new Map<string, Reference>();
    for (const item of board.data?.items ?? []) {
      const ref = toReference(item);
      if (ref) unique.set(refKey(ref), ref);
    }
    return [...unique.values()].sort((a, b) => refKey(a).localeCompare(refKey(b)));
  }, [board.data]);
  const resolved = useQuery({
    queryKey: [...key, "refs", refs.map(refKey)],
    queryFn: ({ signal }) => resolveAll(refs, signal),
    enabled: refs.length > 0,
    placeholderData: keepPreviousData,
    // A poster's link is good for fifteen minutes.
    refetchInterval: 10 * 60_000,
    ...onReturn,
  });

  const items = React.useMemo(() => (board.data?.items ?? []).map((item) => toCanvasItem(item, resolved.data)), [board.data, resolved.data]);
  const edges = React.useMemo(() => (board.data?.edges ?? []).map(({ id, from, to, style }) => ({ id, from, to, style })), [board.data]);

  const now = () => client.getQueryData<CanvasBoardData>(key)!;
  const patch = React.useCallback(
    (change: (data: CanvasBoardData) => Partial<CanvasBoardData>) => client.setQueryData<CanvasBoardData>(key, (data) => data && { ...data, ...change(data) }),
    [client, key],
  );
  const put = (changed: readonly CanvasItemWire[]) => {
    const by = new Map(changed.map((item) => [item.id, item]));
    patch((data) => ({ items: [...data.items.map((item) => by.get(item.id) ?? item), ...changed.filter((item) => !data.items.some((one) => one.id === item.id))] }));
  };
  const drop = (ids: ReadonlySet<string>) =>
    patch((data) => ({ items: data.items.filter((item) => !ids.has(item.id)), edges: data.edges.filter((edge) => !ids.has(edge.from) && !ids.has(edge.to)) }));

  const undone = React.useRef<Step[]>([]);
  const [steps, setSteps] = React.useState(0);
  const remember = (step: Step) => {
    undone.current = [...undone.current, step].slice(-UNDO_STEPS);
    setSteps(undone.current.length);
  };
  /** A card that was removed and put back has a new id: earlier steps mean that one. */
  const renamed = React.useRef(new Map<string, string>());
  const current = (id: string): string => {
    const next = renamed.current.get(id);
    return next ? current(next) : id;
  };

  const queue = React.useRef<Promise<unknown>>(Promise.resolve());
  function run<T>(task: () => Promise<T>, fallback: string): Promise<T | undefined> {
    const next = queue.current.then(task).catch((error: unknown) => {
      push({ message: errorCopy(error, fallback), tone: "urgent" });
      void client.invalidateQueries({ queryKey: key });
      return undefined;
    });
    queue.current = next;
    return next;
  }

  /**
   * What someone else changed: the removed go at once, and the rest is read again, after the
   * changes still on their way so that none of them is undone on the screen. A burst reads once.
   */
  const reading = React.useRef(false);
  const sync = (removedIds: readonly string[]) => {
    if (removedIds.length) drop(new Set(removedIds));
    if (reading.current) return;
    reading.current = true;
    queue.current = queue.current.then(() => {
      reading.current = false;
      return client.refetchQueries({ queryKey: key, exact: true });
    });
  };

  async function sendMoves(moves: readonly CanvasMove[]) {
    const held = new Map(now().items.map((item) => [item.id, item]));
    const asked = moves.map((move) => ({ ...move, id: current(move.id) })).filter((move) => held.has(move.id));
    if (asked.length === 0) return [];
    const before = asked.map(({ id }) => ({ id, x: held.get(id)!.x, y: held.get(id)!.y }));
    patch((data) => ({ items: data.items.map((item) => ({ ...item, ...asked.find((move) => move.id === item.id) })) }));
    const { items: results } = await canvasApi.updateItems(projectId, asked.map(({ id, x, y }) => ({ id, expectedRowVersion: held.get(id)!.rowVersion, x, y })));
    put(results.flatMap((result) => (result.status === "gone" ? [] : [result.item])));
    drop(new Set(results.filter((result) => result.status === "gone").map((result) => result.id)));
    if (results.some((result) => result.status !== "ok")) push({ message: MOVED_MESSAGE, tone: "attention" });
    return before.filter(({ id }) => results.some((result) => result.id === id && result.status === "ok"));
  }

  const move = (moves: CanvasMove[]) =>
    void run(async () => {
      // Where they are now, before the answer: the next press of an arrow goes on from there.
      const before = await sendMoves(moves);
      if (before.length) remember(async () => void (await sendMoves(before)));
    }, "It could not be moved.");

  async function removeNow(ids: ReadonlySet<string>) {
    await canvasApi.removeItems(projectId, [...ids]);
    drop(ids);
  }

  const add = (specs: readonly CardSpec[], at: { x: number; y: number }) =>
    run(async () => {
      const taken = [...now().items];
      const placed = specs.map((spec) => {
        const size = cardSize(spec.kind);
        const spot = freeSpot(taken, at, size);
        taken.push({ ...spot, ...size } as CanvasItemWire);
        return { ...spec, ...spot, ...size };
      });
      const { items: made } = await canvasApi.addItems(projectId, placed, crypto.randomUUID());
      put(made);
      remember(async () => removeNow(new Set(made.map((item) => current(item.id)))));
      return made;
    }, "It could not be added.");

  const remove = (id: string) =>
    void run(async () => {
      const item = now().items.find((one) => one.id === current(id));
      if (!item) return;
      const arrows = now().edges.filter((edge) => edge.from === item.id || edge.to === item.id);
      await removeNow(new Set([item.id]));
      remember(async () => {
        const { kind, ref, noteText, title, x, y, width, height, tone } = item;
        const { items: made } = await canvasApi.addItems(
          projectId,
          [{ kind, ...(ref ? { ref } : {}), ...(noteText === undefined ? {} : { noteText }), ...(title === undefined ? {} : { title }), x, y, width, height, tone }],
          crypto.randomUUID(),
        );
        put(made);
        renamed.current.set(item.id, made[0]!.id);
        for (const { from, to, style, label, tone: colour } of arrows) {
          const { edge } = await canvasApi.addEdge(projectId, { fromItemId: current(from), toItemId: current(to), style, label, ...(colour ? { tone: colour } : {}) });
          patch((data) => ({ edges: [...data.edges, edge] }));
        }
      });
    }, "It could not be removed.");

  const connect = (from: string, to: string) =>
    void run(async () => {
      const { edge } = await canvasApi.addEdge(projectId, { fromItemId: current(from), toItemId: current(to) });
      patch((data) => ({ edges: [...data.edges.filter((one) => one.id !== edge.id), edge] }));
      remember(async () => {
        const made = now().edges.find((one) => one.id === edge.id);
        if (!made) return;
        await canvasApi.removeEdge(projectId, made.id, made.rowVersion);
        patch((data) => ({ edges: data.edges.filter((one) => one.id !== made.id) }));
      });
    }, "The arrow could not be drawn.");

  /** `stale`: someone else changed it, and the card now holds theirs. */
  const saveNote = (id: string, noteText: string, expectedRowVersion: number) =>
    run(async () => {
      if (!now().items.some((one) => one.id === id)) return "gone" as const;
      const { items: results } = await canvasApi.updateItems(projectId, [{ id, expectedRowVersion, noteText }]);
      const result = results[0]!;
      if (result.status === "gone") drop(new Set([id]));
      else put([result.item]);
      return result.status;
    }, "The note could not be saved.");

  const undo = () =>
    void run(async () => {
      const step = undone.current.pop();
      setSteps(undone.current.length);
      await step?.();
    }, "That could not be undone.");

  return { board, resolved, items, edges, sync, move, add, remove, connect, saveNote, undo, canUndo: steps > 0 };
}
