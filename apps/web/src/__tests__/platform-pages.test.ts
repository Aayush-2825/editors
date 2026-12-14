/** D17: the platform console reads and writes through `/api/v1/platform/*` only. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api-client";

/** The signed-in user's own identity: no tenant data. */
const IDENTITY = ["/api/v1/me"];

const methodsUsedBy = (file: string) => {
  const source = readFileSync(path.resolve(__dirname, "..", file), "utf8");
  return [...new Set([...source.matchAll(/(?<!typeof )\bapi\.(\w+)\(/g)].map((m) => m[1]!))];
};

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
    const methods = methodsUsedBy("app/admin/page.tsx");
    expect(methods.length).toBeGreaterThan(5);
    const paths = await pathsOf(methods);
    expect(paths).toHaveLength(methods.length);
    expect(paths.filter((p) => !p.startsWith("/api/v1/platform/") && !IDENTITY.includes(p))).toEqual([]);
  });

  it("its own shell calls no tenant route", async () => {
    const source = readFileSync(path.resolve(__dirname, "..", "app/admin/page.tsx"), "utf8");
    expect(source).not.toContain("AppStudioFrame");
    const paths = await pathsOf(methodsUsedBy("components/studio/platform-shell.tsx"));
    expect(paths.filter((p) => !IDENTITY.includes(p))).toEqual([]);
    // No search box, workspace switcher or notification feed to reach one with.
    const shell = readFileSync(path.resolve(__dirname, "..", "components/studio/platform-shell.tsx"), "utf8");
    for (const tenantOnly of ["searchWorkspace", "createAuthHandoff", "useWorkspaceNotifications"]) {
      expect(shell).not.toContain(tenantOnly);
    }
  });
});
