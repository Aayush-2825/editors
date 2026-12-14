/** D17: the platform console reads and writes through `/api/v1/platform/*` only. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api-client";

/** The signed-in user's own identity: no tenant data. */
const IDENTITY = ["/api/v1/me"];

/**
 * The shared studio shell on `/admin` still has the workspace search box and
 * switcher. A5.3b removes them from platform pages.
 */
const SHELL_EXCEPTIONS = ["/api/v1/workspace/search", "/api/v1/auth/handoff"];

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

  it("the shell around it has only the known exceptions", async () => {
    const paths = await pathsOf(methodsUsedBy("components/studio/app-studio-frame.tsx"));
    expect(paths.filter((p) => !IDENTITY.includes(p)).sort()).toEqual([...SHELL_EXCEPTIONS].sort());
  });
});
