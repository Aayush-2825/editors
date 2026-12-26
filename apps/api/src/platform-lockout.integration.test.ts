/** D17: the platform admin flag adds nothing on tenant routes. */
import { eq, users, workspaceMembers } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  app,
  B_MARK,
  cookie,
  handle,
  routes,
  snapshotB,
  startHarness,
  stopHarness,
} from "../test/fixtures.js";

beforeAll(startHarness, 60_000);
afterAll(stopHarness);

const setPlatformAdmin = (isPlatformAdmin: boolean) =>
  handle.db.update(users).set({ isPlatformAdmin }).where(eq(users.email, "maya@starship.test"));

const PARAMS: Record<string, string> = {
  assetId: "asset",
  channelId: "channel",
  projectId: "project",
  reservationId: "reservation",
  scriptId: "script",
  taskId: "task",
  versionId: "version",
};

/** Every tenant GET route, filled with the ids of one seeded workspace. */
const tenantReads = (ws: "a" | "b") =>
  routes
    .filter((route) => route.method === "GET" && route.url.startsWith("/api/v1/workspace"))
    .map((route) =>
      route.url.replace(/:(\w+)/g, (_match, name: string) =>
        name === "variantName" ? "720p.m3u8" : name === "scope" ? "tasks" : `${PARAMS[name] ?? name}-${ws}`,
      ),
    )
    .map((url) => (url.endsWith("/search") ? `${url}?q=note` : url))
    .map((url) => (url.endsWith("/hierarchy/nodes") ? `${url}?clientId=client-${ws}` : url))
    .map((url) => (url.endsWith("/reviewer-candidates") ? `${url}?stage=internal` : url))
    .map((url) => (url.endsWith("/inbox") ? `${url}?tab=updates` : url))
    .map((url) => (url.endsWith("/diff") ? `${url}?against=script-version-${ws}` : url))
    .sort();

const request = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, slug: string, payload?: object) =>
  app.inject({
    method,
    url,
    headers: { cookie, "x-workspace-slug": slug },
    ...(payload ? { payload } : {}),
  });

/** Owner and project-manager actions. */
const WRITES: ["POST" | "PATCH" | "DELETE", string, object?][] = [
  ["POST", "/api/v1/workspace/invitations", { email: "new@starship.test", role: "editor" }],
  ["PATCH", "/api/v1/workspace/members/member-a/role", { role: "agency_owner" }],
  ["POST", "/api/v1/workspace/projects", { name: "Taken" }],
  ["DELETE", "/api/v1/workspace/projects/project-a"],
  ["POST", "/api/v1/workspace/billing/invoices", { provider: "manual" }],
];

describe("a platform admin who is also a member", () => {
  it("reads exactly what an ordinary member of the same role reads", async () => {
    await handle.db.update(workspaceMembers).set({ role: "editor" }).where(eq(workspaceMembers.id, "member-a"));
    const urls = tenantReads("a");
    expect(urls.length).toBeGreaterThan(20);
    const readAll = async () => {
      const results: { url: string; status: number; body: string }[] = [];
      for (const url of urls) {
        const response = await request("GET", url, "studio-a");
        results.push({ url, status: response.statusCode, body: response.body });
      }
      return results;
    };
    await setPlatformAdmin(false);
    const ordinary = await readAll();
    // Not vacuous: an editor really does read most of these.
    expect(ordinary.filter((r) => r.status === 200).length).toBeGreaterThan(10);
    await setPlatformAdmin(true);
    expect(await readAll()).toEqual(ordinary);
  });

  it("gets no owner powers", async () => {
    await setPlatformAdmin(true);
    for (const [method, url, payload] of WRITES) {
      const response = await request(method, url, "studio-a", payload);
      expect(response.statusCode, `${method} ${url} → ${response.body}`).toBe(403);
    }
  });
});

describe("a platform admin who is not a member", () => {
  it("is refused everywhere in the workspace, and changes nothing", async () => {
    await setPlatformAdmin(true);
    const before = await snapshotB();
    for (const url of tenantReads("b")) {
      const response = await request("GET", url, "studio-b");
      expect(response.statusCode, `${url} → ${response.body}`).toBe(403);
    }
    for (const [method, url, payload] of WRITES) {
      const response = await request(method, url.replace(/-a\b/g, "-b"), "studio-b", payload);
      expect(response.statusCode, `${method} ${url} → ${response.body}`).toBe(403);
    }
    const handoff = await request("POST", "/api/v1/auth/handoff", "studio-b", { targetSlug: "studio-b" });
    expect(handoff.statusCode, handoff.body).toBe(403);
    expect(await snapshotB()).toEqual(before);
  });

  it("sees metadata on platform routes, never content", async () => {
    await setPlatformAdmin(true);
    for (const url of [
      "/api/v1/platform/workspaces",
      "/api/v1/platform/billing",
      "/api/v1/platform/workspaces/b/billing",
      "/api/v1/platform/access-requests",
    ]) {
      const response = await app.inject({ method: "GET", url, headers: { cookie } });
      expect(response.statusCode, `${url} → ${response.body}`).toBe(200);
      // The workspace's own name is metadata; every seeded title and note is "<mark> …".
      expect(response.body).not.toContain(`${B_MARK} `);
    }
  });
});
