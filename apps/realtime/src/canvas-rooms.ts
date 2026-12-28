/**
 * Live board rooms (CANVAS-MODE-PLAN §11). Staff who may view a project's board are told which
 * cards changed, by id, and who else is on it. Nothing a card holds is ever sent.
 *
 * Joining asks `authorize`, and so does every send, of each socket, before it is written to:
 * a removal, a lower role, an archived project or a revoked session stops the next message
 * even when nothing told this server of it. A sweep asks the same while the board is still.
 * Each node acts on its own sockets only, as for chat events.
 */
import type { AppAuth } from "@repo/auth";
import { authorize, loadActor, loadPolicyContext } from "@repo/authz";
import { eq, projects, workspaces, type createRepository } from "@repo/db";
import { CANVAS_EVENTS_CHANNEL, canvasChangeMessageSchema, type CanvasChangeMessage, type WorkspaceRole } from "@repo/shared";
import type { Redis } from "ioredis";
import type { Server, Socket } from "socket.io";

export const canvasRoom = (workspaceId: string, projectId: string) => `ws:${workspaceId}:canvas:${projectId}`;
const ROOM = /^ws:[^:]+:canvas:(.+)$/;
const ID_LENGTH = 200;

interface Watcher {
  readonly userId: string;
  readonly userName: string;
  readonly workspaceId: string;
  readonly role: WorkspaceRole;
}

/** `gone`: the socket itself is no longer theirs to hold. `refused`: this board is not theirs to see. */
type Verdict = "ok" | "refused" | "gone";

export interface CanvasRoomsOptions {
  readonly io: Server;
  readonly repository: ReturnType<typeof createRepository>;
  readonly auth: Pick<AppAuth, "api">;
  /** A dedicated connection: a subscribed connection can run no other command. */
  readonly subscriber: Redis;
  readonly sweepMs: number;
  readonly log?: (message: string) => void;
}

export function createCanvasRooms(options: CanvasRoomsOptions) {
  const { io, repository, auth } = options;
  const log = options.log ?? ((message: string) => console.error(message));
  const failed = (what: string) => (error: unknown) => log(`[realtime] Could not ${what}: ${error instanceof Error ? error.message : String(error)}`);

  /** Asked of the database each time: the handshake's answer and a cached cookie are both old. */
  async function judge(socket: Socket, projectId: string): Promise<Verdict> {
    const { userId, workspaceId, role } = socket.data as Watcher;
    const session = await auth.api.getSession({
      headers: new Headers({ cookie: socket.handshake.headers.cookie ?? "" }),
      // Looking again must not be what keeps a session alive.
      query: { disableCookieCache: true, disableRefresh: true },
    });
    if (session?.user.id !== userId) return "gone";

    const repo = repository.systemScope(workspaceId, "canvas room");
    const actor = await loadActor(repo, { userId });
    // A role that changed either way: the next handshake loads it.
    if (actor?.kind !== "member" || actor.role !== role) return actor?.kind === "client" ? "refused" : "gone";

    const [workspace] = await repo.select({ status: workspaces.status }).from(workspaces).limit(1);
    if (!workspace || workspace.status === "suspended") return "gone";
    const policy = await loadPolicyContext(repo, actor, { canvasIds: [projectId] });
    if (!authorize(policy, { kind: "workspace", id: workspaceId }, "view_studio").allow) return "refused";
    if (!authorize(policy, { kind: "canvas", id: projectId }, "view").allow) return "refused";
    const [project] = await repo.select({ status: projects.status }).from(projects).where(eq(projects.id, projectId)).limit(1);
    return project && project.status !== "archived" ? "ok" : "refused";
  }

  /** One that cannot be asked is not written to. */
  const verdictOf = (socket: Socket, projectId: string) =>
    judge(socket, projectId).catch((error: unknown): Verdict => {
      failed("check who watches a board")(error);
      return "refused";
    });

  /** The sockets of this node in a room. */
  const inRoom = (room: string): Socket[] =>
    [...(io.of("/").adapter.rooms.get(room) ?? [])].flatMap((id) => io.of("/").sockets.get(id) ?? []);

  /** Who is on the board, told to those on it. */
  function announcePresence(workspaceId: string, projectId: string): void {
    const room = canvasRoom(workspaceId, projectId);
    const people = new Map(inRoom(room).map((socket) => [(socket.data as Watcher).userId, (socket.data as Watcher).userName]));
    io.local.to(room).emit("canvas:presence", { projectId, people: [...people].map(([userId, name]) => ({ userId, name })) });
  }

  async function leave(socket: Socket, projectId: string): Promise<void> {
    const { workspaceId } = socket.data as Watcher;
    await socket.leave(canvasRoom(workspaceId, projectId));
    announcePresence(workspaceId, projectId);
  }

  function putOut(socket: Socket, projectId: string, verdict: Exclude<Verdict, "ok">): void {
    if (verdict === "gone") {
      socket.disconnect(true);
      return;
    }
    socket.emit("canvas:closed", { projectId });
    void leave(socket, projectId);
  }

  /**
   * Asks again for each of these sockets, once for each person's session and board, and puts out
   * whoever lost it. Answers with those who may still be written to.
   */
  async function stillAllowed(watching: readonly { socket: Socket; projectId: string }[]): Promise<Socket[]> {
    const answers = new Map<string, Promise<Verdict>>();
    const allowed: Socket[] = [];
    await Promise.all(
      watching.map(async ({ socket, projectId }) => {
        const key = JSON.stringify([(socket.data as Watcher).userId, (socket.data as Watcher).role, socket.handshake.headers.cookie, projectId]);
        if (!answers.has(key)) answers.set(key, verdictOf(socket, projectId));
        const verdict = await answers.get(key)!;
        // It may have left or been put out while this was asked.
        if (!socket.rooms.has(canvasRoom((socket.data as Watcher).workspaceId, projectId))) return;
        if (verdict === "ok") allowed.push(socket);
        else putOut(socket, projectId, verdict);
      }),
    );
    return allowed;
  }

  /** Every board each of these sockets is on. */
  const boardsOf = (sockets: Iterable<Socket>) =>
    [...sockets].flatMap((socket) =>
      [...socket.rooms].flatMap((room) => {
        const projectId = ROOM.exec(room)?.[1];
        return projectId ? [{ socket, projectId }] : [];
      }),
    );

  async function send({ workspaceId, ...change }: CanvasChangeMessage): Promise<void> {
    const sockets = inRoom(canvasRoom(workspaceId, change.projectId));
    for (const socket of await stillAllowed(sockets.map((socket) => ({ socket, projectId: change.projectId })))) {
      socket.emit("canvas:changed", change);
    }
  }

  options.subscriber.on("message", (channel: string, raw: string) => {
    if (channel !== CANVAS_EVENTS_CHANNEL) return;
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return;
    }
    const message = canvasChangeMessageSchema.safeParse(json);
    if (message.success) send(message.data).catch(failed("send a board's change"));
  });

  const sweepAll = async () => {
    await stillAllowed(boardsOf(io.of("/").sockets.values()));
  };
  let sweeping = false;
  const sweep = setInterval(() => {
    if (sweeping) return;
    sweeping = true;
    sweepAll()
      .catch(failed("check who watches the boards"))
      .finally(() => (sweeping = false));
  }, options.sweepMs);

  return {
    subscribed: options.subscriber.subscribe(CANVAS_EVENTS_CHANNEL),

    /** The join and leave of one connection. */
    attach(socket: Socket): void {
      const { workspaceId } = socket.data as Watcher;
      socket.on("canvas:join", async (projectId: unknown, acknowledge?: (result: { ok: boolean; code?: string }) => void) => {
        if (typeof projectId !== "string" || !projectId || projectId.length > ID_LENGTH || projectId.includes(":")) {
          acknowledge?.({ ok: false, code: "FORBIDDEN" });
          return;
        }
        if ((await verdictOf(socket, projectId)) !== "ok") {
          acknowledge?.({ ok: false, code: "FORBIDDEN" });
          return;
        }
        await socket.join(canvasRoom(workspaceId, projectId));
        // A change between the check and the join found nobody here to put out.
        const verdict = await verdictOf(socket, projectId);
        if (verdict !== "ok") {
          acknowledge?.({ ok: false, code: "FORBIDDEN" });
          putOut(socket, projectId, verdict);
          return;
        }
        acknowledge?.({ ok: true });
        announcePresence(workspaceId, projectId);
      });
      socket.on("canvas:leave", (projectId: unknown) => {
        if (typeof projectId === "string" && socket.rooms.has(canvasRoom(workspaceId, projectId))) void leave(socket, projectId);
      });
      // `disconnecting` still knows the rooms; they are empty of this socket once it has run.
      socket.on("disconnecting", () => {
        const boards = boardsOf([socket]);
        setImmediate(() => boards.forEach(({ projectId }) => announcePresence(workspaceId, projectId)));
      });
    },

    /** One person's access changed: ask again for every board they have open here. */
    async recheck({ workspaceId, userId }: { workspaceId: string; userId: string }): Promise<void> {
      await stillAllowed(boardsOf(io.of("/").sockets.values()).filter(({ socket }) => (socket.data as Watcher).userId === userId && (socket.data as Watcher).workspaceId === workspaceId));
    },

    close(): void {
      clearInterval(sweep);
    },
  };
}
