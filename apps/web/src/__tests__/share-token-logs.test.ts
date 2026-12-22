import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";

/** The development server prints each request it answers, and it proxies the API. */
const isPrinted = (url: string) => {
  const { logging } = nextConfig;
  const requests = typeof logging === "object" ? logging.incomingRequests : undefined;
  const ignore = typeof requests === "object" ? (requests.ignore ?? []) : [];
  return !ignore.some((pattern) => pattern.test(url));
};

describe("share tokens in the web server's log", () => {
  it.each([
    "/share/tok_123",
    "/api/v1/share/tok_123",
    "/api/v1/share/tok_123/guest",
    "/api/v1/SHARE/tok_123",
    "/api/v1/%73hare/tok_123",
    "/api/v1/%53%48%41%52%45/tok_123",
    "/api/v1/share%2ftok_123",
    "/api/v1/share%2Ftok_123",
    "/sign-in?redirect=/share/tok_123",
    "/health?from=%2Fshare%2Ftok_123",
    "/health?from=%2f%73hare%2ftok_123&x=1",
    "/api/v1/notifications/unsubscribe/tok_123",
    "/api/v1/notifications/%75nsubscribe/tok_123",
  ])("does not print %s", (url) => {
    expect(isPrinted(url)).toBe(false);
  });

  it.each(["/projects", "/api/v1/workspace/share-links", "/shared/1", "/projects?view=share", "/health?from=%2Fshares%2F1"])("still prints %s", (url) => {
    expect(isPrinted(url)).toBe(true);
  });
});
