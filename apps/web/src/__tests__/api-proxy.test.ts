/** The browser reaches the API through this proxy, which forwards only listed headers. */
import type { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { buildUpstreamProxyHeaders } from "../lib/api-proxy";

const request = (headers: Record<string, string>) =>
  ({ headers: new Headers(headers), nextUrl: { protocol: "http:" } }) as unknown as NextRequest;

describe("API proxy headers", () => {
  it("forwards the headers the API client sends", () => {
    const sent = {
      "content-type": "application/json",
      "idempotency-key": "6f1d2f6e-3c6b-4a53-9a43-6f7b2a1d9c11",
      "x-workspace-slug": "studio",
    };
    const forwarded = buildUpstreamProxyHeaders(request(sent));
    for (const [name, value] of Object.entries(sent)) expect(forwarded.get(name)).toBe(value);
  });
});
