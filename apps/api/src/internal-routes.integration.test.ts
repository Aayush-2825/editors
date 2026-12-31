/** `/internal/*` is for the proxy beside the API: not for a visitor, at the proxy or past it. */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, startHarness, stopHarness } from "../test/fixtures.js";

const ASK = "/internal/caddy/allow-domain";
const ask = (domain: string | undefined, options: { remoteAddress?: string; headers?: Record<string, string>; method?: "GET" | "HEAD" } = {}) =>
  app.inject({ method: "GET", url: ASK, ...(domain === undefined ? {} : { query: { domain } }), ...options });

beforeAll(startHarness);
afterAll(stopHarness);

describe("the API's own guard", () => {
  it.each(["127.0.0.1", "::1", "172.30.0.10", "::ffff:172.30.0.10", "10.1.2.3", "192.168.4.5", "fd00::10"])(
    "answers the proxy, which asks from %s with nothing forwarded",
    async (remoteAddress) => {
      const response = await ask("studio-a.localhost", { remoteAddress });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toEqual({ allowed: true, domain: "studio-a.localhost", kind: "tenant", slug: "studio-a" });
      expect((await ask("studio-nowhere.localhost", { remoteAddress })).statusCode).toBe(403);
    },
  );

  const missing = async () => {
    const { statusCode, body } = await app.inject({ method: "GET", url: "/internal/caddy/no-such-route" });
    return { statusCode, body: body.replaceAll("/internal/caddy/no-such-route", "") };
  };
  const seen = (response: Awaited<ReturnType<typeof ask>>) => ({
    statusCode: response.statusCode,
    body: response.body.replaceAll(/\/internal\/caddy\/allow-domain(\?domain=[^"\s]*)?/g, ""),
  });

  it.each(["203.0.113.9", "::ffff:203.0.113.9", "2001:db8::1", "172.32.0.1"])(
    "is not there for %s, whether the workspace is or not",
    async (remoteAddress) => {
      const [known, unknown] = [await ask("studio-a.localhost", { remoteAddress }), await ask("studio-nowhere.localhost", { remoteAddress })];
      expect(known.statusCode).toBe(404);
      expect(seen(known)).toEqual(await missing());
      expect(seen(unknown)).toEqual(await missing());
    },
  );

  // The proxy adds these to everything it passes on for somebody, and nothing to what it asks itself.
  it.each([
    ["x-forwarded-for", "203.0.113.9"],
    ["x-forwarded-for", "127.0.0.1"],
    ["x-forwarded-host", "api.codec.test"],
    ["x-forwarded-proto", "https"],
    ["x-real-ip", "127.0.0.1"],
    ["forwarded", "for=127.0.0.1"],
    ["via", "1.1 Caddy"],
  ])("is not there for a request that was passed on (%s: %s)", async (name, value) => {
    for (const remoteAddress of ["127.0.0.1", "172.30.0.10"]) {
      const response = await ask("studio-a.localhost", { remoteAddress, headers: { [name]: value } });
      expect(response.statusCode).toBe(404);
      expect(seen(response)).toEqual(await missing());
    }
    expect((await ask("studio-a.localhost", { method: "HEAD", headers: { [name]: value } })).statusCode).toBe(404);
  });

  it.each([
    ["nothing", undefined, "missing_domain"],
    ["blanks", "  ", "missing_domain"],
    ["a name too long to be one", `${"a.".repeat(130)}localhost`, "invalid_domain"],
    ["a label too long to be one", `${"a".repeat(64)}.localhost`, "invalid_domain"],
    ["an address", "http://studio-a.localhost/", "invalid_domain"],
    ["a port", "studio-a.localhost:3000", "invalid_domain"],
    ["a wildcard", "*.localhost", "invalid_domain"],
    ["a line break", "studio-a.localhost\r\nx: y", "invalid_domain"],
  ])("refuses %s before it looks anything up", async (_label, domain, reason) => {
    const response = await ask(domain);
    expect(response.statusCode, response.body).toBe(400);
    expect(response.json()).toEqual({ allowed: false, domain: "", reason });
  });

  it("answers so many questions a minute about one name, and still answers for the others", async () => {
    const answers = [];
    for (let i = 0; i < 40; i += 1) answers.push(await ask("asked-again.localhost", { remoteAddress: "10.8.8.8" }));
    expect(answers.map((response) => response.statusCode)).toEqual([...Array(30).fill(403), ...Array(10).fill(429)]);
    expect(answers.at(-1)!.json()).toMatchObject({ code: "RATE_LIMITED" });
    expect(Number(answers.at(-1)!.headers["retry-after"])).toBeGreaterThan(0);
    expect((await ask("studio-a.localhost", { remoteAddress: "10.8.8.8" })).statusCode).toBe(200);
  });

  it("answers so many questions a minute and no more", async () => {
    const answers = [];
    for (let i = 0; i < 310; i += 1) answers.push((await ask(`guess-${i}.localhost`, { remoteAddress: "10.9.9.9" })).statusCode);
    expect(answers.slice(0, 300).every((status) => status === 403)).toBe(true);
    expect(answers.slice(300)).toEqual(Array.from({ length: 10 }, () => 429));
  });
});

describe("the proxy in front", () => {
  const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
  /** Every site of a Caddyfile, commented out or not, by its address. */
  const sitesOf = (text: string) =>
    [...text.replaceAll(/^#[ \t]{0,3}(?=\t|\S*\{\$|\}|\*)/gm, "").matchAll(/^(\S*\{\$\w+[^\n]*) \{\n([\s\S]*?)^\}/gm)].map(([, address, body]) => ({
      address: address!,
      body: body!,
    }));
  const BLOCK = `(no_internal) {
	@internal path /internal /internal/*
	respond @internal 404
}`;

  it.each([
    ["Caddyfile", 4],
    [".planning/DEMO-RUNBOOK.md", 3],
  ])("%s: every site of ours turns /internal away before it passes anything on", (path, count) => {
    const text = read(path);
    expect(text).toContain(BLOCK);
    const sites = sitesOf(text);
    expect(sites.map((site) => site.address)).toHaveLength(count);
    for (const { address, body } of sites) {
      expect(body, address).toMatch(/^\timport no_internal$/m);
      // `handle` runs before `respond`, so one that catches everything would let it through.
      expect(body, address).not.toMatch(/^\thandle \{/m);
    }
  });

  const ON_DEMAND = "docker/caddy/on-demand.sites.caddy";
  const directives = (path: string) => read(path).split("\n").filter((line) => line.trim() && !line.trim().startsWith("#"));

  it("the on-demand site turns /internal away too", () => {
    const text = read(ON_DEMAND);
    expect(text).toMatch(/^https:\/\/ \{$/m);
    expect(text).toMatch(/^\timport no_internal$/m);
    expect(text).not.toMatch(/^\thandle \{/m);
  });

  it("sends payment webhooks straight to the API wherever the web app is served", () => {
    const caddyfile = read("Caddyfile");
    expect(caddyfile).toContain("(billing_webhooks) {\n\thandle /api/v1/webhooks/* {\n\t\treverse_proxy api:4000\n\t}\n}");
    const serveTheWeb = [...sitesOf(caddyfile), { address: ON_DEMAND, body: read(ON_DEMAND) }].filter((site) => site.body.includes("web:3000"));
    expect(serveTheWeb).toHaveLength(3);
    for (const { address, body } of serveTheWeb) expect(body, address).toContain("import billing_webhooks\n");
  });

  it("issues certificates on demand only when told to, and then only after asking", () => {
    const caddyfile = read("Caddyfile");
    for (const part of ["global", "sites"]) {
      expect(caddyfile).toContain(`import docker/caddy/{$CADDY_TENANT_TLS:off}.${part}.caddy`);
      expect(directives(`docker/caddy/off.${part}.caddy`)).toEqual([]);
    }
    expect(directives("docker/caddy/on-demand.global.caddy")).toEqual([
      "on_demand_tls {",
      "\task {$CADDY_TLS_ASK_URL:http://api:4000/internal/tls-ask}",
      "}",
    ]);
    expect(read(ON_DEMAND)).toMatch(/^\ttls \{\n\t\ton_demand\n\t\}$/m);
    expect(read("docker-compose.prod.yml")).toContain("- ./docker/caddy:/etc/caddy/docker/caddy:ro");
  });
});
