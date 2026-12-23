/** What the API's log may say about a request (B6a). */
import type { FastifyServerOptions } from "fastify";

/** Each letter as it is or percent-encoded: the router decodes a path before it matches. */
const word = (text: string) =>
  [...text].map((letter) => `(?:${letter}|%${letter.charCodeAt(0).toString(16)}|%${letter.toUpperCase().charCodeAt(0).toString(16)})`).join("");
const SLASH = "(?:\\/|%2f)";
/** `/share/<token>` and `/unsubscribe/<token>`, also doubled, percent-encoded, or inside another address. */
const SHARE_TOKEN = new RegExp(`(${SLASH}(?:${word("share")}|${word("unsubscribe")})${SLASH}+)[^/?#&"\\\\\\s]+`, "gi");

/** The one token opens the share, the other stops a person's mails, so it is a secret wherever an address is written. */
export const redactShareTokens = (text: string) => text.replace(SHARE_TOKEN, "$1[redacted]");

/**
 * On the finished line and not on `req.url`, because an address is also written
 * in messages (a route that does not exist) and in errors.
 */
export function loggerOptions(logger: boolean | { readonly stream: { write(line: string): void } }): FastifyServerOptions["logger"] {
  if (!logger) return false;
  return { ...(logger === true ? {} : logger), hooks: { streamWrite: redactShareTokens } };
}
