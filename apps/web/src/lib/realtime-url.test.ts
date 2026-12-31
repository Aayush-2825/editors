import { readFileSync } from "node:fs";
import path from "node:path";
import { isTrustedWorkspaceOrigin } from "@repo/shared";
import { describe, expect, it } from "vitest";
import { getRealtimeSocketOrigin, getRealtimeWsOrigin } from "./realtime-url";

describe("getRealtimeSocketOrigin", () => {
  it("uses the current tenant hostname in local development", () => {
    expect(
      getRealtimeSocketOrigin({
        hostname: "agency.localhost",
        origin: "http://agency.localhost:3000",
        protocol: "http:",
      }),
    ).toBe("http://agency.localhost:4001");
  });

  it("honours the configured realtime port in local development", () => {
    expect(
      getRealtimeSocketOrigin(
        {
          hostname: "agency.localhost",
          origin: "http://agency.localhost:3000",
          protocol: "http:",
        },
        "http://localhost:4002",
      ),
    ).toBe("http://agency.localhost:4002");
  });

  it("uses the configured realtime port for loopback and LAN development hosts", () => {
    expect(
      getRealtimeSocketOrigin(
        {
          hostname: "127.0.0.1",
          origin: "http://127.0.0.1:3000",
          protocol: "http:",
        },
        "http://localhost:4002",
      ),
    ).toBe("http://127.0.0.1:4002");
    expect(
      getRealtimeSocketOrigin(
        {
          hostname: "192.168.1.20",
          origin: "http://192.168.1.20:3000",
          protocol: "http:",
        },
        "http://localhost:4001",
      ),
    ).toBe("http://192.168.1.20:4001");
  });

  it("uses the app origin behind production same-origin proxying", () => {
    expect(
      getRealtimeSocketOrigin({
        hostname: "agency.codecstudio.com",
        origin: "https://agency.codecstudio.com",
        protocol: "https:",
      }),
    ).toBe("https://agency.codecstudio.com");
  });
});

describe("getRealtimeWsOrigin", () => {
  const dev = { rootDomain: "localhost", appDomain: "localhost", apiDomain: "localhost", realtimeDomain: "ws.yourdomain.com" };
  const prod = { rootDomain: "example.com", appDomain: "app.example.com", apiDomain: "api.example.com", realtimeDomain: "ws.example.com" };

  it.each([
    ["a workspace in development", "http://starship.localhost:3000", "http://localhost:4001", "ws://starship.localhost:4001", dev],
    ["the control plane in development", "http://localhost:3000", "http://localhost:4001", "ws://localhost:4001", dev],
    ["another realtime port in development", "http://starship.localhost:3000", "http://localhost:4002", "ws://starship.localhost:4002", dev],
    ["a workspace in production", "https://acme.example.com", "https://ws.example.com", "wss://acme.example.com", prod],
    ["the control plane in production", "https://app.example.com", "https://ws.example.com", "wss://app.example.com", prod],
  ])("keeps %s on the host that has the session cookie", (_name, page, configured, expected, domains) => {
    const at = new URL(page);
    const origin = getRealtimeWsOrigin(at, configured);
    // The cookie has no Domain, so a browser sends it to exactly this host, on any port.
    expect(new URL(origin).hostname).toBe(at.hostname);
    expect(origin).toBe(expected);
    // The rule the realtime server applies to the page's origin (`isAllowedYjsOrigin`).
    expect(isTrustedWorkspaceOrigin(at.origin, domains)).toBe(true);
  });
});

/** In production the page's own host must hand both live connections to the realtime service. */
describe("Caddyfile", () => {
  const caddyfile = readFileSync(path.resolve(import.meta.dirname, "../../../../Caddyfile"), "utf8");
  // The on-demand workspace site, imported when `CADDY_TENANT_TLS=on-demand`.
  const onDemand = readFileSync(path.resolve(import.meta.dirname, "../../../../docker/caddy/on-demand.sites.caddy"), "utf8");
  // The wildcard workspace site is a comment until it is chosen, so it counts as well.
  const written = caddyfile
    .replace(/^#[ \t]*/gm, "")
    .split(/^(?=\S*\{\$[A-Z_]+:)/m)
    .slice(1)
    .filter((site) => site.includes("reverse_proxy web:3000"));
  const sites = [...written, onDemand.slice(onDemand.indexOf("https://"))];

  it("has the app site and both workspace sites", () => {
    expect(sites.map((site) => site.split(":")[0])).toEqual(["{$APP_DOMAIN", "*.{$ROOT_DOMAIN", "https"]);
  });

  it.each(["/socket.io*", "/yjs*"])("sends %s to the realtime service on every site that serves pages", (route) => {
    for (const site of sites) {
      expect(site.replace(/\s+/g, " "), site.split("\n")[0]).toContain(`handle ${route} { reverse_proxy realtime:4001 }`);
    }
  });
});
