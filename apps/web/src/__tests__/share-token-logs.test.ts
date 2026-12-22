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
  it.each(["/share/tok_123", "/api/v1/share/tok_123", "/api/v1/share/tok_123/guest"])("does not print %s", (url) => {
    expect(isPrinted(url)).toBe(false);
  });

  it.each(["/projects", "/api/v1/workspace/share-links"])("still prints %s", (url) => {
    expect(isPrinted(url)).toBe(true);
  });
});
