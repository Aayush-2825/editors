import { describe, expect, it } from "vitest";
import {
  evaluateCaddyDomain,
  extractTenantSlugFromHost,
  extractTenantSlugFromOrigin,
  isAllowedCorsOrigin,
  isValidTenantSlug,
  stripPort,
  type DomainConfig,
} from "./domain.js";

const prodConfig: DomainConfig = {
  nodeEnv: "production",
  rootDomain: "studio.example.com",
  appDomain: "app.studio.example.com",
  apiDomain: "api.studio.example.com",
  realtimeDomain: "ws.studio.example.com",
  appUrl: "https://app.studio.example.com",
  apiUrl: "https://api.studio.example.com",
};

const devConfig: DomainConfig = {
  nodeEnv: "development",
  rootDomain: "localhost",
  appDomain: "app.localhost",
  apiDomain: "api.localhost",
  realtimeDomain: "ws.localhost",
  appUrl: "http://localhost:3000",
  apiUrl: "http://localhost:4000",
};

describe("domain & tenant slug helpers", () => {
  it("strips ports and validates tenant slugs", () => {
    expect(stripPort("acme.localhost:3000")).toBe("acme.localhost");
    expect(stripPort("[::1]:4000")).toBe("[::1]");
    expect(isValidTenantSlug("acme-films")).toBe(true);
    expect(isValidTenantSlug("app")).toBe(false);
    expect(isValidTenantSlug("api")).toBe(false);
    expect(isValidTenantSlug("-bad")).toBe(false);
  });

  it("extracts tenant slug from host and origin", () => {
    expect(extractTenantSlugFromHost("acme.localhost:3000", "localhost")).toBe("acme");
    expect(extractTenantSlugFromHost("app.localhost:3000", "localhost")).toBeNull();
    expect(extractTenantSlugFromHost("localhost:3000", "localhost")).toBeNull();
    expect(
      extractTenantSlugFromOrigin("https://northstar.studio.example.com", "studio.example.com"),
    ).toBe("northstar");
    expect(extractTenantSlugFromOrigin("https://evil.com", "studio.example.com")).toBeNull();
  });

  it("validates dynamic CORS origins against control plane and active workspace slugs", async () => {
    const activeSlugs = new Set(["acme"]);
    const check = async (slug: string) => activeSlugs.has(slug);

    expect(
      await isAllowedCorsOrigin("https://app.studio.example.com", prodConfig, check),
    ).toBe(true);
    expect(
      await isAllowedCorsOrigin("https://acme.studio.example.com", prodConfig, check),
    ).toBe(true);
    expect(
      await isAllowedCorsOrigin("http://acme.studio.example.com", prodConfig, check),
    ).toBe(false);
    expect(
      await isAllowedCorsOrigin("https://inactive.studio.example.com", prodConfig, check),
    ).toBe(false);
    expect(await isAllowedCorsOrigin("https://evil.com", prodConfig, check)).toBe(false);

    expect(await isAllowedCorsOrigin("http://localhost:3000", devConfig, check)).toBe(true);
    expect(await isAllowedCorsOrigin("http://acme.localhost:3000", devConfig, check)).toBe(true);
    expect(await isAllowedCorsOrigin("http://unknown.localhost:3000", devConfig, check)).toBe(
      false,
    );
  });

  it("evaluates Caddy on_demand_tls allow-domain decisions", async () => {
    const activeSlugs = new Set(["acme"]);
    const check = async (slug: string) => activeSlugs.has(slug);

    expect(await evaluateCaddyDomain("app.studio.example.com", prodConfig, check)).toEqual({
      allowed: true,
      domain: "app.studio.example.com",
      kind: "control_plane",
    });
    expect(await evaluateCaddyDomain("acme.studio.example.com", prodConfig, check)).toEqual({
      allowed: true,
      domain: "acme.studio.example.com",
      kind: "tenant",
      slug: "acme",
    });
    expect(
      await evaluateCaddyDomain("suspended.studio.example.com", prodConfig, check),
    ).toEqual({
      allowed: false,
      domain: "suspended.studio.example.com",
      reason: "workspace_not_active",
    });
    expect(await evaluateCaddyDomain("attacker.com", prodConfig, check)).toEqual({
      allowed: false,
      domain: "attacker.com",
      reason: "invalid_domain",
    });
  });
});
