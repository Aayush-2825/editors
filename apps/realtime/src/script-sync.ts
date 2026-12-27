/**
 * Live script sync (SV1): Hocuspocus on `/yjs`, fed by our own WebSocket server.
 *
 * Hocuspocus 4 does not serve sockets we create: `handleConnection` returns a
 * ClientConnection and the caller must forward every message to `handleMessage`
 * and the close to `handleClose`. Nothing else here is optional either:
 * a foreign origin or an unknown path is refused at the upgrade, a document name
 * must be exactly `script:<uuid>`, sizes are limited, and an open connection
 * is checked again when its person's access changes, and every so often besides.
 *
 * Only this server opens a document, so it also answers the API: what a script says
 * at this moment, and putting an older version in its place (SV2, `script-live.ts`).
 */
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { AppAuth } from "@repo/auth";
import {
  and,
  eq,
  insertScriptVersion,
  isNull,
  projectMemberAssignments,
  projects,
  scriptMembers,
  scripts,
  scriptVersions,
  users,
  workspaceMembers,
  workspaces,
  writeAuditLog,
  type createRepository,
  type Database,
  type ScopedRepository,
} from "@repo/db";
import { findScriptWorkspace } from "@repo/db/lookups";
import {
  canEditScript,
  canViewScriptByVisibility,
  isWorkspaceWritable,
  type AccessChangedEvent,
  type LiveScriptRequest,
  type ScriptSnapshot,
  type WorkspaceRole,
  type WorkspaceStatus,
} from "@repo/shared";
import { Hocuspocus, type Connection, type Document } from "@hocuspocus/server";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import * as Y from "yjs";
import { replaceScript, scriptBlocks } from "./script-blocks.js";
import { LiveScriptError } from "./script-live.js";
import { fillEmptyScript, SCRIPT_FRAGMENT, scriptPlainText } from "./script-text.js";
import {
  CLOSE_DOCUMENT_TOO_LARGE,
  CLOSE_FORBIDDEN,
  CLOSE_WORKSPACE_STATUS,
  DEFAULT_YJS_LIMITS,
  isHost,
  parseScriptDocumentName,
  routeUpgrade,
  type YjsLimits,
} from "./yjs-guard.js";

export interface ScriptSyncOptions {
  readonly db: Database;
  readonly repository: ReturnType<typeof createRepository>;
  readonly auth: Pick<AppAuth, "api">;
  /** Whether a page of this origin may open a socket: the rule Socket.IO is held to as well. */
  readonly mayConnect: (origin: string | undefined) => Promise<boolean>;
  readonly limits?: Partial<YjsLimits>;
  readonly log?: (message: string) => void;
}

/** What is stored with each open connection, for the next check of its access. */
export interface ConnectionContext {
  readonly userId: string;
  readonly workspaceId: string;
  readonly scriptId: string;
  /** The workspace was locked when this was last asked, so an unlock may let them write. */
  locked: boolean;
}

type ScriptAccess =
  | {
      readonly ok: true;
      readonly role: WorkspaceRole;
      readonly workspaceId: string;
      readonly readOnly: boolean;
      readonly locked: boolean;
      /** They could write, were the script and its project not archived. */
      readonly onlyArchived: boolean;
    }
  | { readonly ok: false; readonly reason: "SCRIPT_NOT_FOUND" | "WORKSPACE_UNAVAILABLE" | "FORBIDDEN" };

const toBytes = (data: RawData): Uint8Array => {
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data));
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
};

const refuse = (socket: Duplex, status: 400 | 403, text: string) => {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
};

type CloseEventLike = NonNullable<Parameters<Connection["close"]>[0]>;

/** Takes one connection off its document: no more writes from it, and its editor is told why. */
function evict(connection: Connection, code: number, reason: string) {
  // Messages already on the wire must not be applied once this returns.
  connection.readOnly = true;
  connection.close({ code, reason } as CloseEventLike);
  connection.webSocket.close(code, reason);
}

/**
 * Closes a connection whose person may no longer open the script, and one that may do more or
 * less than it did: the editor connects again by itself and is told what it may do now, which
 * it cannot be told otherwise.
 */
function applyAccess(connection: Connection, access: ScriptAccess) {
  if (!access.ok) evict(connection, CLOSE_FORBIDDEN, access.reason);
  else if (access.readOnly !== connection.readOnly) evict(connection, CLOSE_WORKSPACE_STATUS, "WORKSPACE_STATUS_CHANGED");
}

export function createScriptSync(options: ScriptSyncOptions) {
  const limits: YjsLimits = { ...DEFAULT_YJS_LIMITS, ...options.limits };
  const log = options.log ?? ((message: string) => console.error(message));
  const pendingByDocument = new Map<string, number>();
  /** The size of each document the last time it was measured, and the bytes sent since. */
  const measured = new WeakMap<Document, { size: number; since: number }>();

  /** A document is named by script alone, so its workspace is looked up first. */
  const scriptScope = async (scriptId: string) => {
    const found = await findScriptWorkspace(options.db, scriptId);
    return found ? options.repository.systemScope(found.workspaceId, "script collaboration") : null;
  };

  /** The one rule for opening a script, used when connecting and again when access changes. */
  async function authorizeScript(userId: string, scriptId: string): Promise<ScriptAccess> {
    const repo = await scriptScope(scriptId);
    return repo ? accessTo(repo, userId, scriptId) : { ok: false, reason: "SCRIPT_NOT_FOUND" };
  }

  /** The same with what `repo` reads: inside a transaction, as things stand under its locks. */
  async function accessTo(repo: ScopedRepository, userId: string, scriptId: string): Promise<ScriptAccess> {
    const [script] = await repo.select().from(scripts).where(eq(scripts.id, scriptId)).limit(1);
    if (!script || script.deletedAt) return { ok: false, reason: "SCRIPT_NOT_FOUND" };

    const [workspace] = await repo
      .select({ status: workspaces.status })
      .from(workspaces)
      .where(eq(workspaces.id, script.workspaceId))
      .limit(1);
    if (!workspace || workspace.status === "suspended") return { ok: false, reason: "WORKSPACE_UNAVAILABLE" };

    const [member] = await repo
      .select({ id: workspaceMembers.id, role: workspaceMembers.role })
      .from(workspaceMembers)
      // A deleted account keeps its memberships, and its session cookie is good for five minutes more.
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(and(eq(workspaceMembers.workspaceId, script.workspaceId), eq(workspaceMembers.userId, userId), isNull(users.deletedAt)))
      .limit(1);
    if (!member) return { ok: false, reason: "FORBIDDEN" };

    let isAssignedToProject = false;
    let isArchived = script.archivedAt !== null;
    if (script.projectId) {
      const [project] = await repo
        .select({ status: projects.status, deletedAt: projects.deletedAt })
        .from(projects)
        .where(eq(projects.id, script.projectId))
        .limit(1);
      if (project?.deletedAt) return { ok: false, reason: "FORBIDDEN" };
      isArchived ||= project?.status === "archived";
      const [assignment] = await repo
        .select({ id: projectMemberAssignments.id })
        .from(projectMemberAssignments)
        .where(and(eq(projectMemberAssignments.projectId, script.projectId), eq(projectMemberAssignments.memberId, member.id)))
        .limit(1);
      isAssignedToProject = Boolean(assignment);
    }

    const named =
      script.visibility === "restricted"
        ? await repo
            .select({ userId: scriptMembers.userId })
            .from(scriptMembers)
            .where(and(eq(scriptMembers.scriptId, scriptId), eq(scriptMembers.userId, userId)))
        : [];

    const mayView = canViewScriptByVisibility({
      role: member.role,
      userId,
      visibility: script.visibility,
      createdByUserId: script.createdByUserId,
      allowedUserIds: named.map((row) => row.userId),
      isAssignedToProject,
    });
    if (!mayView) return { ok: false, reason: "FORBIDDEN" };
    const mayWrite = workspace.status !== "read_only" && canEditScript(member.role);
    return {
      ok: true,
      role: member.role,
      workspaceId: script.workspaceId,
      locked: workspace.status === "read_only",
      readOnly: !mayWrite || isArchived,
      onlyArchived: mayWrite && isArchived,
    };
  }

  /** Throws unless this access lets them change the script, saying which of the reasons it is. */
  function assertMayWrite(access: ScriptAccess): asserts access is Extract<ScriptAccess, { ok: true }> {
    if (!access.ok) throw new LiveScriptError(access.reason === "SCRIPT_NOT_FOUND" ? "SCRIPT_NOT_FOUND" : "FORBIDDEN");
    if (access.readOnly) throw new LiveScriptError(access.onlyArchived ? "SCRIPT_ARCHIVED" : "FORBIDDEN");
  }

  /** Puts what is stored of a script into an empty document. False when there is no such script. */
  async function loadInto(document: Y.Doc, scriptId: string): Promise<boolean> {
    const repo = await scriptScope(scriptId);
    const [script] = repo
      ? await repo
          .select({ yjsState: scripts.yjsState, yjsStateBin: scripts.yjsStateBin, plainText: scripts.plainText })
          .from(scripts)
          .where(eq(scripts.id, scriptId))
          .limit(1)
      : [];
    if (!script) return false;
    // Both hold the same document. A server of before 0027 writes the old column alone, so
    // after one the old column is ahead: merged, whichever is ahead wins and nothing doubles.
    if (script.yjsStateBin) Y.applyUpdate(document, new Uint8Array(script.yjsStateBin));
    if (script.yjsState) Y.applyUpdate(document, new Uint8Array(Buffer.from(script.yjsState, "base64")));
    // Before anything is stored: the text may be the script's only copy, and the store writes over it.
    fillEmptyScript(document, script.plainText);
    return true;
  }

  const storedColumns = (document: Y.Doc, state = Y.encodeStateAsUpdate(document)) => ({
    yjsState: Buffer.from(state).toString("base64"),
    yjsStateBin: Buffer.from(state),
    plainText: scriptPlainText(document),
    updatedAt: new Date(),
  });

  /** Called at once and without waiting, so all three parts are of the same moment. */
  const snapshotOf = (document: Y.Doc): ScriptSnapshot => ({
    yjsState: Buffer.from(Y.encodeStateAsUpdate(document)).toString("base64"),
    plainText: scriptPlainText(document),
    content: scriptBlocks(document),
  });

  /** One restore at a time for each script. */
  const restoring = new Map<string, Promise<unknown>>();
  function inTurn<T>(scriptId: string, work: () => Promise<T>): Promise<T> {
    const turn = (restoring.get(scriptId) ?? Promise.resolve()).then(work, work);
    const settled = turn.catch(() => undefined).finally(() => {
      if (restoring.get(scriptId) === settled) restoring.delete(scriptId);
    });
    restoring.set(scriptId, settled);
    return turn;
  }

  async function restoreVersion(request: Extract<LiveScriptRequest, { kind: "restore" }>): Promise<void> {
    const { scriptId, versionId, actorUserId } = request;
    const access = await authorizeScript(actorUserId, scriptId);
    assertMayWrite(access);
    const repo = options.repository.systemScope(access.workspaceId, "script restore");
    const [version] = await repo.select().from(scriptVersions).where(and(eq(scriptVersions.id, versionId), eq(scriptVersions.scriptId, scriptId))).limit(1);
    if (!version) throw new LiveScriptError("VERSION_NOT_FOUND");
    const source = new Y.Doc();
    if (version.yjsState) Y.applyUpdate(source, new Uint8Array(Buffer.from(version.yjsState, "base64")));
    fillEmptyScript(source, version.plainText);

    const context: ConnectionContext = { userId: actorUserId, workspaceId: access.workspaceId, scriptId, locked: false };
    const direct = await hocuspocus.openDirectConnection(`script:${scriptId}`, context);
    try {
      const document = direct.document!;
      const trial = new Y.Doc();
      Y.applyUpdate(trial, Y.encodeStateAsUpdate(document));
      replaceScript(trial, source);
      if (Y.encodeStateAsUpdate(trial).byteLength > limits.documentBytes) throw new LiveScriptError("DOCUMENT_TOO_LARGE");

      // What was there and what takes its place, with nothing in between: an edit is in the one or on top of the other.
      const origin = { source: "local", context } as const;
      const undo = new Y.UndoManager(document.getXmlFragment(SCRIPT_FRAGMENT), { trackedOrigins: new Set([origin]) });
      const before = snapshotOf(document);
      replaceScript(document, source, origin);
      const after = storedColumns(document);
      try {
        await repo.transaction(async (tx) => {
          const kept = await insertScriptVersion(tx, {
            ...before, scriptId, label: `Before restoring v${version.versionNumber}`, reason: "restore", createdByUserId: actorUserId,
          });
          if (!kept) throw new LiveScriptError("SCRIPT_NOT_FOUND");
          // That took the script's lock. What was allowed at the start may not be any more: an
          // archive, a lock of the workspace or a change of role that came first is obeyed.
          assertMayWrite(await accessTo(tx, actorUserId, scriptId));
          await tx.update(scripts).set(after).where(eq(scripts.id, scriptId));
          await writeAuditLog(tx, {
            workspaceId: access.workspaceId,
            actorUserId,
            action: "script.restored",
            targetType: "script",
            targetId: scriptId,
            ipAddress: request.ipAddress,
            userAgent: request.userAgent,
            metadata: { versionId, versionNumber: version.versionNumber, keptVersionId: kept.id },
          });
        });
      } catch (error) {
        // The old text was not kept, so it comes back; what others wrote meanwhile stays.
        undo.undo();
        throw error;
      } finally {
        undo.destroy();
      }
    } finally {
      await direct.disconnect();
    }
  }

  const hocuspocus = new Hocuspocus<ConnectionContext>({
    quiet: true,
    debounce: 2_000,
    maxDebounce: 10_000,
    async onAuthenticate(ctx) {
      const scriptId = parseScriptDocumentName(ctx.documentName);
      if (!scriptId) throw new Error("INVALID_DOCUMENT");

      const session = await options.auth.api.getSession({
        headers: new Headers({ cookie: ctx.requestHeaders.get("cookie") ?? "" }),
      });
      if (!session?.user) throw new Error("UNAUTHORIZED");

      // Held across the checks below, so connections that arrive together are all counted.
      pendingByDocument.set(ctx.documentName, (pendingByDocument.get(ctx.documentName) ?? 0) + 1);
      try {
        // There is a window between this check and the connection being registered
        // (when `onAuthenticate` returns). A change handled in it finds no connection
        // to close and is not replayed, so `connected` asks once more.
        const access = await authorizeScript(session.user.id, scriptId);
        if (!access.ok) throw new Error(access.reason);

        const open = hocuspocus.documents.get(ctx.documentName)?.getConnectionsCount() ?? 0;
        const waiting = (pendingByDocument.get(ctx.documentName) ?? 1) - 1;
        if (open + waiting >= limits.connectionsPerDocument) {
          // The person may open this script, so the editor can be told why it was refused.
          throw Object.assign(new Error("TOO_MANY_CONNECTIONS"), { reason: "TOO_MANY_CONNECTIONS" });
        }

        if (access.readOnly) ctx.connectionConfig.readOnly = true;
        return { userId: session.user.id, workspaceId: access.workspaceId, scriptId, locked: access.locked };
      } finally {
        const left = (pendingByDocument.get(ctx.documentName) ?? 1) - 1;
        if (left <= 0) pendingByDocument.delete(ctx.documentName);
        else pendingByDocument.set(ctx.documentName, left);
      }
    },
    async connected({ connection, context }) {
      try {
        const access = await authorizeScript(context.userId, context.scriptId);
        applyAccess(connection, access);
      } catch (error) {
        // Thrown on, it would tell the editor "refused" for good and leave the connection writing. It tries again.
        log(`[realtime] Could not check a connection again: ${error instanceof Error ? error.message : String(error)}`);
        evict(connection, CLOSE_WORKSPACE_STATUS, "WORKSPACE_STATUS_CHANGED");
      }
    },
    async onLoadDocument(ctx) {
      const scriptId = parseScriptDocumentName(ctx.documentName);
      if (scriptId) await loadInto(ctx.document, scriptId);
    },
    async onChange(ctx) {
      // The real size is worth measuring only once enough has been added to matter.
      const known = measured.get(ctx.document) ?? { size: 0, since: Number.POSITIVE_INFINITY };
      known.since += ctx.update.byteLength;
      if (known.size < limits.documentBytes / 2 && known.since < limits.documentBytes / 8) {
        measured.set(ctx.document, known);
        return;
      }
      const size = Y.encodeStateAsUpdate(ctx.document).byteLength;
      measured.set(ctx.document, { size, since: 0 });
      if (size <= limits.documentBytes) return;
      for (const connection of ctx.document.getConnections()) {
        evict(connection, CLOSE_DOCUMENT_TOO_LARGE, "DOCUMENT_TOO_LARGE");
      }
    },
    async onStoreDocument(ctx) {
      const scriptId = parseScriptDocumentName(ctx.documentName);
      const repo = scriptId ? await scriptScope(scriptId) : null;
      if (!scriptId || !repo) return;
      const state = Y.encodeStateAsUpdate(ctx.document);
      if (state.byteLength > limits.documentBytes) {
        log(`[realtime] Not storing ${ctx.documentName}: ${state.byteLength} bytes is over the ${limits.documentBytes} limit.`);
        return;
      }
      await repo
        .update(scripts)
        .set(storedColumns(ctx.document, state))
        .where(eq(scripts.id, scriptId));
    },
  });

  async function recheckWhere(concerns: (context: ConnectionContext) => boolean): Promise<void> {
    const answers = new Map<string, Promise<ScriptAccess>>();
    for (const document of [...hocuspocus.documents.values()]) {
      for (const connection of document.getConnections()) {
        const context = connection.context as Partial<ConnectionContext> | undefined;
        if (!context?.scriptId || !context.userId || !concerns(context as ConnectionContext)) continue;
        const { userId, scriptId } = context;
        const key = `${userId} ${scriptId}`;
        if (!answers.has(key)) answers.set(key, authorizeScript(userId, scriptId));
        try {
          applyAccess(connection, await answers.get(key)!);
        } catch (error) {
          // One that cannot be read keeps nobody else's from being read.
          log(`[realtime] Could not check a connection again: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
  }

  const wss = new WebSocketServer({ noServer: true, maxPayload: limits.messageBytes });
  wss.on("connection", (ws: WebSocket, req: IncomingMessage) => {
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (typeof value === "string") headers.set(name, value);
      else if (Array.isArray(value)) headers.set(name, value.join(", "));
    }
    const request = new Request(new URL(req.url ?? "/yjs", "http://realtime.invalid"), { headers });
    const connection = hocuspocus.handleConnection(ws as never, request);

    // Hocuspocus 4 serves nothing on a socket it did not create unless these are forwarded.
    ws.on("message", (data, isBinary) => {
      if (!isBinary) {
        ws.close(1003, "Binary frames only");
        return;
      }
      try {
        connection.handleMessage(toBytes(data));
      } catch (error) {
        log(`[realtime] A document message failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
    ws.on("pong", () => connection.touch());
    ws.on("close", (code, reason) => connection.handleClose({ code, reason: reason.toString() } as CloseEventLike));
    ws.on("error", () => undefined); // `close` follows
  });

  return {
    hocuspocus,

    /** Handles an upgrade for `/yjs`. Returns false for a path that belongs to someone else (Socket.IO). */
    handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
      const route = routeUpgrade(req.url);
      if (route === "socket.io") return false;
      if (route === "unknown") {
        refuse(socket, 400, "Bad Request");
        return true;
      }
      if (!isHost(req.headers.host)) {
        refuse(socket, 400, "Bad Request");
        return true;
      }
      // The visitor may leave while their origin is looked up.
      const gone = () => socket.destroy();
      socket.on("error", gone);
      void options.mayConnect(req.headers.origin).then((allowed) => {
        socket.off("error", gone);
        if (socket.destroyed) return;
        if (allowed) wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
        else refuse(socket, 403, "Forbidden");
      });
      return true;
    },

    /** Whether the script is one of this server's database: another's answers for its own. */
    async knows(scriptId: string): Promise<boolean> {
      return (await findScriptWorkspace(options.db, scriptId)) !== null;
    },
    isOpen: (scriptId: string) => hocuspocus.documents.has(`script:${scriptId}`),

    /** The script as everyone who has it open sees it now; as stored when nobody has. */
    async read(scriptId: string): Promise<ScriptSnapshot> {
      const live = hocuspocus.documents.get(`script:${scriptId}`);
      if (live) return snapshotOf(live);
      const document = new Y.Doc();
      if (!(await loadInto(document, scriptId))) throw new LiveScriptError("SCRIPT_NOT_FOUND");
      return snapshotOf(hocuspocus.documents.get(`script:${scriptId}`) ?? document);
    },
    restore: (request: Extract<LiveScriptRequest, { kind: "restore" }>) => inTurn(request.scriptId, () => restoreVersion(request)),

    /**
     * Someone's access changed (§5.8): ask the same question as when they
     * connected, again, for each document they have open here.
     */
    recheck: (event: AccessChangedEvent) => recheckWhere((context) => context.userId === event.userId && context.workspaceId === event.workspaceId),
    /** Who may open or edit this one script changed. */
    recheckScript: (workspaceId: string, scriptId: string) => recheckWhere((context) => context.scriptId === scriptId && context.workspaceId === workspaceId),
    /** Everyone: for what nobody sends a message about, such as an archived project, and for a message that was lost. */
    recheckAll: () => recheckWhere(() => true),

    /**
     * The workspace's status changed: whoever can still write in a locked workspace,
     * or may write again in an open one, is closed. The editor connects again by
     * itself and is told what it may do, which it cannot be told otherwise.
     */
    async recheckWorkspace(workspaceId: string, status: WorkspaceStatus): Promise<void> {
      const answers = new Map<string, Promise<ScriptAccess>>();
      for (const document of [...hocuspocus.documents.values()]) {
        for (const connection of document.getConnections()) {
          const context = connection.context as Partial<ConnectionContext> | undefined;
          if (!context?.scriptId || !context.userId || context.workspaceId !== workspaceId) continue;
          if (isWorkspaceWritable(status)) {
            // Read-only for another reason, their role or an archived project, stays as it is.
            if (!connection.readOnly || !context.locked) continue;
            const key = `${context.userId} ${context.scriptId}`;
            if (!answers.has(key)) answers.set(key, authorizeScript(context.userId, context.scriptId));
            const access = await answers.get(key)!;
            if (!access.ok || access.readOnly) continue;
          } else if (status !== "suspended" && connection.readOnly) continue;
          evict(connection, CLOSE_WORKSPACE_STATUS, "WORKSPACE_STATUS_CHANGED");
        }
      }
    },

    /** The workspaces whose scripts are open here. */
    workspaceIds(): Set<string> {
      const connections = [...hocuspocus.documents.values()].flatMap((document) => document.getConnections());
      return new Set(connections.flatMap(({ context }) => (context as Partial<ConnectionContext> | undefined)?.workspaceId ?? []));
    },

    close() {
      wss.close();
      hocuspocus.closeConnections();
    },
  };
}
