/** What the proxy in front adds to an answer, and where it sends a request. What Caddy makes of it is checked by hand with `caddy validate`. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const text = readFileSync(new URL("../../../Caddyfile", import.meta.url), "utf8").replaceAll("\r\n", "\n");
/** The wildcard workspace site (Option A) is a comment until it is chosen, so it counts as well. */
const active = text.replaceAll(/^#[ \t]{0,3}(?=\t|\S*\{\$|\}|\*)/gm, "");
const sites = [...active.matchAll(/^(\S*)\{\$(\w+)[^\n]* \{\n([\s\S]*?)^\}/gm)].map(([, wildcard, name, body]) => ({ name: `${wildcard}${name}`, body: body! }));
/** The on-demand site (Option B), in the file that `CADDY_TENANT_TLS=on-demand` imports. */
const onDemand = readFileSync(new URL("../../../docker/caddy/on-demand.sites.caddy", import.meta.url), "utf8").replaceAll("\r\n", "\n");
sites.push({ name: "https://", body: /^https:\/\/ \{\n([\s\S]*?)^\}/m.exec(onDemand)![1]! });
const named = (name: string) => sites.filter((site) => site.name === name);
const snippet = (name: string) => new RegExp(`^\\(${name}\\) \\{\\n([\\s\\S]*?)^\\}`, "m").exec(text)?.[1] ?? "";
const flat = (body: string) => body.replace(/\s+/g, " ");

it("has the app, the API, the realtime service and both ways to serve a workspace", () => {
  expect(sites.map(({ name }) => name)).toEqual(["APP_DOMAIN", "API_DOMAIN", "REALTIME_DOMAIN", "*.ROOT_DOMAIN", "https://"]);
});

describe("search engines", () => {
  it("are kept out of the API, the realtime service and every workspace", () => {
    expect(snippet("private")).toMatch(/^\theader >X-Robots-Tag "noindex, nofollow"$/m);
    for (const { name, body } of [...named("API_DOMAIN"), ...named("REALTIME_DOMAIN"), ...named("*.ROOT_DOMAIN"), ...named("https://")]) {
      expect(body, name).toMatch(/^\timport private$/m);
    }
  });

  it("see of the app its public pages alone", () => {
    const { body } = named("APP_DOMAIN")[0]!;
    const list = /^\t@public path (.+)$/m.exec(body)![1]!.split(" ");
    expect(list).toEqual(["/", "/terms", "/privacy", "/contact", "/request-access", "/sign-in", "/forgot-password"]);
    expect(body).toMatch(/^\t@private not path (.+)$/m);
    expect(/^\t@private not path (.+)$/m.exec(body)![1]!.split(" ")).toEqual(list);
    expect(body).toMatch(/^\theader @private >X-Robots-Tag "noindex, nofollow"$/m);
    // An exact path: `/share*` or `/reset-password` must never count as public.
    expect(list.filter((path) => path.includes("*"))).toEqual([]);
  });
});

describe("the address of a page that holds a token", () => {
  it("is told to no other site, and by default none is", () => {
    expect(snippet("private")).toMatch(/^\theader >Referrer-Policy no-referrer$/m);
    const { body } = named("APP_DOMAIN")[0]!;
    expect(body).toMatch(/^\theader @private >Referrer-Policy no-referrer$/m);
    expect(body).toMatch(/^\theader @public >Referrer-Policy strict-origin-when-cross-origin$/m);
  });
});

describe("the API on the page's own address", () => {
  it("is asked directly on every site that serves pages", () => {
    const pages = sites.filter(({ body }) => body.includes("reverse_proxy web:3000"));
    expect(pages).toHaveLength(3);
    for (const { name, body } of pages) expect(flat(body), name).toContain("handle /api/v1* { reverse_proxy api:4000 }");
  });

  it("still turns /internal away first", () => {
    for (const { name, body } of sites) expect(body, name).toMatch(/^\timport no_internal$/m);
    expect(snippet("no_internal")).toContain("respond @internal 404");
  });

  it("only as long as the web app has nothing of its own there but the pass-through", async () => {
    const { readdir } = await import("node:fs/promises");
    const files = await readdir(new URL("../../web/src/app/api/v1/", import.meta.url), { recursive: true, withFileTypes: true });
    expect(files.filter((file) => file.isFile()).map((file) => file.name)).toEqual(["route.ts"]);
    expect(readFileSync(new URL("../../web/src/app/api/v1/[...path]/route.ts", import.meta.url), "utf8")).toContain('forwardApiRequest(request, "/api/v1"');
  });
});
