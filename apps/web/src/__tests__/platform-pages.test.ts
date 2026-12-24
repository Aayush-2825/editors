/** D17: the platform console reads and writes through `/api/v1/platform/*` only. */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api-client";

/** The signed-in user's own identity: no tenant data. */
const IDENTITY = ["/api/v1/me"];

const read = (file: string) => readFileSync(path.resolve(__dirname, "..", file), "utf8");

/** The page and everything it is made of. */
const CONSOLE = [
  "app/admin/page.tsx",
  ...readdirSync(path.resolve(__dirname, "../components/platform")).map((file) => `components/platform/${file}`),
];

const methodsUsedBy = (...files: string[]) => [
  ...new Set(files.flatMap((file) => [...read(file).matchAll(/(?<!typeof )\bapi\.(\w+)\(/g)].map((m) => m[1]!))),
];

/** The path each client method requests. */
async function pathsOf(methods: string[]): Promise<string[]> {
  const paths: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    paths.push(new URL(url, "http://api.test").pathname);
    return new Response("{}", { status: 200 });
  });
  const client = api as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  for (const method of methods) await client[method]!("x", "x", 1);
  return paths;
}

afterEach(() => vi.unstubAllGlobals());

describe("platform console API calls", () => {
  it("the page calls only platform routes", async () => {
    const methods = methodsUsedBy(...CONSOLE);
    expect(methods.length).toBeGreaterThan(12);
    const paths = await pathsOf(methods);
    expect(paths).toHaveLength(methods.length);
    expect(paths.filter((p) => !p.startsWith("/api/v1/platform/") && !IDENTITY.includes(p))).toEqual([]);
  });

  it("its own shell calls no tenant route", async () => {
    for (const file of CONSOLE) expect(read(file)).not.toContain("AppStudioFrame");
    const paths = await pathsOf(methodsUsedBy("components/shell/platform-shell.tsx"));
    expect(paths.filter((p) => !IDENTITY.includes(p))).toEqual([]);
    // No search box, workspace switcher or notification feed to reach one with.
    const shell = readFileSync(path.resolve(__dirname, "..", "components/shell/platform-shell.tsx"), "utf8");
    for (const tenantOnly of ["searchWorkspace", "createAuthHandoff", "useWorkspaceNotifications"]) {
      expect(shell).not.toContain(tenantOnly);
    }
  });
});
