"use client";

/**
 * The live room of a project's board (CANVAS-MODE-PLAN §11), on the socket the studio already
 * holds. It is told which cards changed, by id, and who else is there.
 */
import * as React from "react";
import type { CanvasChange } from "@repo/shared";
import { useChatRealtime } from "@/components/chat/chat-realtime-provider";

const FIRST_RETRY_MS = 1_000;
const LAST_RETRY_MS = 30_000;
const ACK_MS = 5_000;

export interface Person {
  userId: string;
  name: string;
}

/** `onChange` is also called after a join, for what was missed before it. */
export function useCanvasRoom(projectId: string, onChange: (removedIds: readonly string[]) => void) {
  const { socket } = useChatRealtime();
  const [people, setPeople] = React.useState<readonly Person[]>([]);
  const changed = React.useRef(onChange);
  React.useLayoutEffect(() => {
    changed.current = onChange;
  });

  React.useEffect(() => {
    if (!socket) return;
    let disposed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let wait = FIRST_RETRY_MS;
    /** Each join has a number: the answer to an earlier one is of no interest. */
    let asked = 0;

    const join = () => {
      clearTimeout(retry);
      // Offline, the socket would keep the message and send it on top of the one sent on connect.
      if (!socket.connected) return;
      const turn = ++asked;
      socket.timeout(ACK_MS).emit("canvas:join", projectId, (error: Error | null, result?: { ok: boolean; code?: string }) => {
        if (disposed || turn !== asked) return;
        if (!error && result?.ok) {
          wait = FIRST_RETRY_MS;
          changed.current([]);
        } else if (error || result?.code === "SERVER_ERROR") {
          retry = setTimeout(join, wait);
          wait = Math.min(wait * 2, LAST_RETRY_MS);
        } else {
          // Refused: reading the board says what this person may still see.
          setPeople([]);
          changed.current([]);
        }
      });
    };
    const onDisconnect = () => {
      asked += 1;
      clearTimeout(retry);
      setPeople([]);
    };
    const onChanged = (change: CanvasChange) => {
      if (change.projectId === projectId) changed.current(change.removedIds);
    };
    const onPresence = (list: { projectId: string; people: Person[] }) => {
      if (list.projectId === projectId) setPeople(list.people);
    };
    const onClosed = ({ projectId: closed }: { projectId: string }) => {
      if (closed !== projectId) return;
      onDisconnect();
      changed.current([]);
    };

    socket.on("connect", join);
    socket.on("disconnect", onDisconnect);
    socket.on("canvas:changed", onChanged);
    socket.on("canvas:presence", onPresence);
    socket.on("canvas:closed", onClosed);
    join();

    return () => {
      disposed = true;
      clearTimeout(retry);
      socket.off("connect", join);
      socket.off("disconnect", onDisconnect);
      socket.off("canvas:changed", onChanged);
      socket.off("canvas:presence", onPresence);
      socket.off("canvas:closed", onClosed);
      if (socket.connected) socket.emit("canvas:leave", projectId);
      setPeople([]);
    };
  }, [socket, projectId]);

  return people;
}
