/**
 * Share link tokens that can be written again (B6-PLAN §3.2). The token is an
 * HMAC of the link's id under a named key, so a mail or "Copy link" rebuilds the
 * address and the database still holds only its hash. The keys live in the API
 * and the worker, and never reach a log, an event or a response.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

/** What a guest's "stop these emails" link names: one seat's address, on one share link. */
export interface StopEmailsRef {
  readonly workspaceId: string;
  readonly shareLinkId: string;
  readonly seatId: string;
}

export interface ShareTokens {
  /** The key new links are made with. */
  readonly currentKeyId: string;
  /** Null when the key is no longer configured. */
  token(shareLinkId: string, keyId: string): string | null;
  stopEmailsToken(ref: StopEmailsRef): string;
  /** Null for anything this server did not write. */
  readStopEmailsToken(token: string): StopEmailsRef | null;
}

const KEY = /^([A-Za-z0-9_-]{1,32}):(.{32,})$/;
const DEVELOPMENT_KEYS = "dev:not-a-secret-development-share-link-key";
const mac = (secret: string, message: string) => createHmac("sha256", secret).update(message).digest("base64url");

/** Reads `<id>:<secret>[,<id>:<secret>…]`; the first key makes new links, the rest still open old ones. */
export function createShareTokens(configured: string): ShareTokens {
  const keys = new Map<string, string>();
  for (const [index, part] of configured.split(",").entries()) {
    const [, id, secret] = KEY.exec(part.trim()) ?? [];
    // Never the value: this message ends up in a log.
    if (!id || !secret) throw new Error(`SHARE_LINK_TOKEN_KEYS: key ${index + 1} is not "<id>:<secret of 32 or more characters>".`);
    if (keys.has(id)) throw new Error(`SHARE_LINK_TOKEN_KEYS: key ${index + 1} repeats an id.`);
    keys.set(id, secret);
  }
  const currentKeyId = [...keys.keys()][0]!;
  const stopMac = (keyId: string, ids: readonly string[]) => mac(keys.get(keyId)!, `stop-emails:${ids.join(":")}`);

  return {
    currentKeyId,
    token(shareLinkId, keyId) {
      const secret = keys.get(keyId);
      return secret === undefined ? null : mac(secret, shareLinkId);
    },
    stopEmailsToken({ workspaceId, shareLinkId, seatId }) {
      const ids = [workspaceId, shareLinkId, seatId];
      return [currentKeyId, ...ids, stopMac(currentKeyId, ids)].join(".");
    },
    readStopEmailsToken(token) {
      const [keyId, workspaceId, shareLinkId, seatId, given, ...rest] = token.split(".");
      if (!keyId || !workspaceId || !shareLinkId || !seatId || !given || rest.length > 0 || !keys.has(keyId)) return null;
      const [expected, actual] = [Buffer.from(stopMac(keyId, [workspaceId, shareLinkId, seatId])), Buffer.from(given)];
      return expected.length === actual.length && timingSafeEqual(expected, actual) ? { workspaceId, shareLinkId, seatId } : null;
    },
  };
}

/** From `SHARE_LINK_TOKEN_KEYS`. Production refuses to start without it; elsewhere a fixed key stands in. */
export function loadShareTokens(source: NodeJS.ProcessEnv = process.env): ShareTokens {
  const configured = source.SHARE_LINK_TOKEN_KEYS?.trim();
  if (configured) return createShareTokens(configured);
  if (source.NODE_ENV === "production") throw new Error("SHARE_LINK_TOKEN_KEYS is required in production.");
  return createShareTokens(DEVELOPMENT_KEYS);
}
