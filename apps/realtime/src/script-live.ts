/**
 * What the API asks of the live documents (`LIVE_SCRIPT_CHANNEL`): a script as it is at this
 * moment, and a restore. The answer goes into a list named by the request, where the API waits.
 *
 * Every realtime server hears a request, and one does it: the one that has the script open, or
 * the first to claim it when none has.
 */
import {
  LIVE_SCRIPT_CHANNEL,
  LIVE_SCRIPT_REPLY_TTL_SECONDS,
  liveScriptReplyKey,
  liveScriptRequestSchema,
  type LiveScriptRefusal,
  type LiveScriptReply,
  type LiveScriptRequest,
  type ScriptSnapshot,
} from "@repo/shared";
import type { Redis } from "ioredis";

/** A refusal the API is told the reason of; any other error is `FAILED`. */
export class LiveScriptError extends Error {
  constructor(readonly code: LiveScriptRefusal) {
    super(code);
    this.name = "LiveScriptError";
  }
}

export interface ScriptLiveOptions {
  /** A dedicated connection: a subscribed connection can run no other command. */
  readonly subscriber: Redis;
  readonly redis: Redis;
  readonly scripts: {
    readonly knows: (scriptId: string) => Promise<boolean>;
    readonly isOpen: (scriptId: string) => boolean;
    readonly read: (scriptId: string) => Promise<ScriptSnapshot>;
    readonly restore: (request: Extract<LiveScriptRequest, { kind: "restore" }>) => Promise<void>;
  };
  readonly log?: (message: string) => void;
}

/** How long a server without the script open leaves the request to one that has it. */
const GIVE_WAY_MS = 50;

export async function startScriptLive({ subscriber, redis, scripts, log = console.error }: ScriptLiveOptions): Promise<void> {
  async function answer(request: LiveScriptRequest): Promise<LiveScriptReply> {
    try {
      if (request.kind === "read") return { ok: true, snapshot: await scripts.read(request.scriptId) };
      await scripts.restore(request);
      return { ok: true };
    } catch (error) {
      if (error instanceof LiveScriptError) return { ok: false, code: error.code };
      log(`[realtime] A script could not be ${request.kind === "read" ? "read" : "restored"}: ${error instanceof Error ? error.message : String(error)}`);
      return { ok: false, code: "FAILED" };
    }
  }

  async function handle(request: LiveScriptRequest): Promise<void> {
    if (!(await scripts.knows(request.scriptId))) return;
    if (!scripts.isOpen(request.scriptId)) await new Promise((resolve) => setTimeout(resolve, GIVE_WAY_MS));
    const key = liveScriptReplyKey(request.requestId);
    if ((await redis.set(`${key}:claim`, "1", "EX", LIVE_SCRIPT_REPLY_TTL_SECONDS, "NX")) !== "OK") return;
    if (Date.now() > request.until) return;
    const reply = JSON.stringify(await answer(request));
    await redis.multi().rpush(key, reply).expire(key, LIVE_SCRIPT_REPLY_TTL_SECONDS).exec();
  }

  subscriber.on("message", (channel, raw) => {
    if (channel !== LIVE_SCRIPT_CHANNEL) return;
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return;
    }
    const parsed = liveScriptRequestSchema.safeParse(json);
    if (!parsed.success) return;
    handle(parsed.data).catch((error: unknown) =>
      log(`[realtime] A request about script ${parsed.data.scriptId} failed: ${error instanceof Error ? error.message : String(error)}`),
    );
  });
  await subscriber.subscribe(LIVE_SCRIPT_CHANNEL);
}
