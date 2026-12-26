/** How the API asks the live server about a script, over a real Redis. */
import { randomUUID } from "node:crypto";
import { createRedisClient } from "@repo/auth";
import { LIVE_SCRIPT_CHANNEL, liveScriptReplyKey, liveScriptRequestSchema, REALTIME_ACCESS_CHANNEL, type LiveScriptReply, type LiveScriptRequest } from "@repo/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createLiveScripts } from "./live-scripts.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
const redis = createRedisClient(REDIS_URL);
const server = redis.duplicate();
/** Another session's live server may listen on this Redis too: it leaves alone a script it does not know. */
const scriptId = `live-${randomUUID()}`;
let answer: ((request: LiveScriptRequest) => LiveScriptReply | null) | null = null;
const seen: LiveScriptRequest[] = [];
const told: unknown[] = [];
const live = createLiveScripts(redis, { timeoutSeconds: 1 });

beforeAll(async () => {
  server.on("message", (channel, raw) => {
    if (channel === REALTIME_ACCESS_CHANNEL) return void told.push(JSON.parse(raw));
    const request = liveScriptRequestSchema.parse(JSON.parse(raw));
    if (request.scriptId !== scriptId) return;
    seen.push(request);
    const reply = answer?.(request);
    if (reply) void redis.rpush(liveScriptReplyKey(request.requestId), JSON.stringify(reply));
  });
  await server.subscribe(LIVE_SCRIPT_CHANNEL, REALTIME_ACCESS_CHANNEL);
});
afterEach(() => {
  answer = null;
  seen.length = 0;
});
afterAll(() => {
  redis.disconnect();
  server.disconnect();
});

const snapshot = { yjsState: "AAA=", plainText: "Now", content: [] };
const restore = () => live.restore({ scriptId, versionId: "v", actorUserId: "u", ipAddress: null, userAgent: null });

describe("asking the live server", () => {
  it("gives back what it says, each caller their own", async () => {
    answer = (request) => ({ ok: true, snapshot: { ...snapshot, plainText: request.requestId } });
    const answers = await Promise.all([live.read(scriptId), live.read(scriptId), live.read(scriptId)]);
    expect(answers.map((each) => each.plainText).sort()).toEqual(seen.map((request) => request.requestId).sort());
    answer = () => ({ ok: true });
    await restore();
    expect(seen.at(-1)).toMatchObject({ kind: "restore", scriptId, versionId: "v", actorUserId: "u" });
  });

  it.each([
    ["SCRIPT_NOT_FOUND", 404, "SCRIPT_NOT_FOUND"],
    ["VERSION_NOT_FOUND", 404, "VERSION_NOT_FOUND"],
    ["FORBIDDEN", 403, "FORBIDDEN"],
    ["SCRIPT_ARCHIVED", 409, "SCRIPT_ARCHIVED"],
    ["DOCUMENT_TOO_LARGE", 422, "SCRIPT_TOO_LARGE"],
    ["FAILED", 503, "LIVE_SCRIPT_UNAVAILABLE"],
  ] as const)("a refusal %s is a %i", async (code, statusCode, answered) => {
    answer = () => ({ ok: false, code });
    await expect(restore()).rejects.toMatchObject({ statusCode, code: answered });
  });

  it("nobody there, nobody answering, an answer that is none, and no Redis at all are 503", async () => {
    const unavailable = { statusCode: 503, code: "LIVE_SCRIPT_UNAVAILABLE" };
    await expect(live.read(scriptId)).rejects.toMatchObject(unavailable);
    answer = () => ({ ok: true });
    await expect(live.read(scriptId)).rejects.toMatchObject(unavailable);
    await expect(createLiveScripts(undefined).read(scriptId)).rejects.toMatchObject(unavailable);
    await expect(createLiveScripts(undefined).accessChanged("w", scriptId)).resolves.toBeUndefined();
  });

  it("says that who may open a script changed", async () => {
    await live.accessChanged("w", scriptId);
    await expect.poll(() => told).toContainEqual({ workspaceId: "w", scriptId, change: "script_access" });
  });
});
