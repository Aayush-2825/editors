/**
 * The live server (`apps/realtime`) is the only one that opens a script's document. What the API
 * needs of one it asks there over Redis: the text as everyone has it now, and a restore.
 */
import { randomUUID } from "node:crypto";
import {
  LIVE_SCRIPT_CHANNEL,
  liveScriptReplyKey,
  REALTIME_ACCESS_CHANNEL,
  type LiveScriptRefusal,
  type LiveScriptReply,
  type LiveScriptRequest,
  type ScriptAccessMessage,
  type ScriptSnapshot,
} from "@repo/shared";
import type { Redis } from "ioredis";
import { ApiHttpError } from "./errors.js";

type Asked<Kind extends LiveScriptRequest["kind"]> = Omit<Extract<LiveScriptRequest, { kind: Kind }>, "requestId" | "until" | "kind">;

export interface LiveScripts {
  readonly read: (scriptId: string) => Promise<ScriptSnapshot>;
  readonly restore: (request: Asked<"restore">) => Promise<void>;
  /** Who may open or edit it changed: whoever has it open is asked about again, at once. Call it after the commit; it never throws. */
  readonly accessChanged: (workspaceId: string, scriptId: string) => Promise<void>;
}

const unavailable = () =>
  new ApiHttpError(503, "LIVE_SCRIPT_UNAVAILABLE", "The script could not be reached just now. Look at it again before you retry.");

const REFUSALS: Record<LiveScriptRefusal, () => ApiHttpError> = {
  SCRIPT_NOT_FOUND: () => new ApiHttpError(404, "SCRIPT_NOT_FOUND", "Script not found."),
  VERSION_NOT_FOUND: () => new ApiHttpError(404, "VERSION_NOT_FOUND", "Version not found."),
  FORBIDDEN: () => new ApiHttpError(403, "FORBIDDEN", "You do not have permission to perform this action."),
  SCRIPT_ARCHIVED: () => new ApiHttpError(409, "SCRIPT_ARCHIVED", "This script or its project is archived. Put it back first."),
  DOCUMENT_TOO_LARGE: () => new ApiHttpError(422, "SCRIPT_TOO_LARGE", "The script would be too large. It was not changed."),
  FAILED: unavailable,
};

export function createLiveScripts(redis: Redis | undefined, { timeoutSeconds = 10, log = console.error } = {}): LiveScripts {
  async function ask(request: Asked<"read"> & { kind: "read" } | (Asked<"restore"> & { kind: "restore" })): Promise<ScriptSnapshot | undefined> {
    if (!redis) throw unavailable();
    const requestId = randomUUID();
    // Waiting takes a connection for itself.
    const waiting = redis.duplicate({ maxRetriesPerRequest: 1 });
    let reply: LiveScriptReply;
    try {
      waiting.on("error", () => undefined);
      // The live server starts nothing that is asked for later than this, when nobody waits for it.
      const until = Date.now() + timeoutSeconds * 800;
      const listening = await redis.publish(LIVE_SCRIPT_CHANNEL, JSON.stringify({ ...request, requestId, until } satisfies LiveScriptRequest));
      if (listening === 0) throw new Error("no live server is listening");
      const answer = await waiting.blpop(liveScriptReplyKey(requestId), timeoutSeconds);
      if (!answer) throw new Error("the live server did not answer in time");
      reply = JSON.parse(answer[1]) as LiveScriptReply;
    } catch (error) {
      log(`[api] Could not ${request.kind} script ${request.scriptId}: ${error instanceof Error ? error.message : String(error)}`);
      throw unavailable();
    } finally {
      waiting.disconnect();
    }
    if (!reply.ok) throw (REFUSALS[reply.code] ?? unavailable)();
    return reply.snapshot;
  }

  return {
    read: async (scriptId) => {
      const snapshot = await ask({ kind: "read", scriptId });
      if (!snapshot) throw unavailable();
      return snapshot;
    },
    restore: async (request) => {
      await ask({ ...request, kind: "restore" });
    },
    accessChanged: async (workspaceId, scriptId) => {
      try {
        await redis?.publish(REALTIME_ACCESS_CHANNEL, JSON.stringify({ workspaceId, scriptId, change: "script_access" } satisfies ScriptAccessMessage));
      } catch (error) {
        // The live server looks again every minute by itself.
        log(`[api] Could not say that access to script ${scriptId} changed: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
  };
}
