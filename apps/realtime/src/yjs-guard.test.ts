import { describe, expect, it } from "vitest";
import { isAllowedYjsOrigin, parseScriptDocumentName, routeUpgrade } from "./yjs-guard.js";

const config = { rootDomain: "localhost", appUrl: "http://localhost:3000", apiUrl: "http://localhost:4000" };
const prod = { rootDomain: "codec.example", appUrl: "https://app.codec.example", apiUrl: "https://api.codec.example" };

describe("parseScriptDocumentName", () => {
  const id = "0b0e6a8e-8d2f-4f6e-9a55-7a3c1f1d2b11";
  it("takes exactly script:<uuid>", () => {
    expect(parseScriptDocumentName(`script:${id}`)).toBe(id);
  });
  it.each([`script:${id.toUpperCase()}`, `script:${id.slice(0, 8).toUpperCase()}${id.slice(8)}`, `script:${id}/../x`, `script:${id} `, `Script:${id}`, `script:`, `script:not-a-uuid`, `workspace:${id}`, id, "", `script:${id}\nscript:${id}`, undefined, 7])(
    "refuses %j",
    (name) => expect(parseScriptDocumentName(name)).toBeNull(),
  );
});

describe("routeUpgrade", () => {
  it.each([
    ["/yjs", "yjs"],
    ["/yjs/", "yjs"],
    ["/yjs?x=1", "yjs"],
    ["/socket.io/?EIO=4", "socket.io"],
    ["/yjsx", "unknown"],
    ["/yjs/../admin", "unknown"],
    ["/", "unknown"],
    [undefined, "unknown"],
  ])("%s is %s", (url, route) => expect(routeUpgrade(url)).toBe(route));
});

describe("isAllowedYjsOrigin", () => {
  it("lets a workspace page in, whatever domain the realtime service has of its own", () => {
    expect(isAllowedYjsOrigin("http://starship.localhost:3000", { ...config, realtimeDomain: "ws.yourdomain.com" })).toBe(true);
    expect(isAllowedYjsOrigin("https://acme.codec.example", { ...prod, realtimeDomain: "ws.codec.example" })).toBe(true);
  });

  it.each([
    [undefined, true],
    ["http://localhost:3000", true],
    ["http://localhost:4000", true],
    ["http://studio-a.localhost:3000", true],
    ["https://evil.example", false],
    ["http://localhost:3000.evil.example", false],
    ["http://evil.localhost.evil.example", false],
    ["null", false],
    ["not a url", false],
  ])("%s is %s in development", (origin, allowed) => expect(isAllowedYjsOrigin(origin, config)).toBe(allowed));

  it.each([
    ["https://app.codec.example", true],
    ["https://studio.codec.example", true],
    ["http://studio.codec.example", false],
    ["https://codec.example.evil.example", false],
    ["https://evilcodec.example", false],
  ])("%s is %s in production", (origin, allowed) => expect(isAllowedYjsOrigin(origin, prod)).toBe(allowed));
});
