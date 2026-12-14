/**
 * Every registered route says who may call it (ARCHITECTURE §5.1). A tenant
 * route has to be stopped by `authorize`: with it forced to deny, the route
 * answers that denial and changes nothing. A new route fails this suite until
 * it is listed, and a listed tenant route fails until it asks `authorize`.
 */
import { createAuth } from "@repo/auth";
import type { InjectOptions } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asOwnerA, handle, routes, snapshot, startHarnessWith, stopHarness } from "../test/fixtures.js";
import type { DomainConfig } from "./lib/domain.js";
import { requireRequestAuthz } from "./middleware/authz.js";

const gate = vi.hoisted(() => ({ deny: false, calls: 0 }));

vi.mock("@repo/authz", async (importOriginal) => {
  const real = await importOriginal<typeof import("@repo/authz")>();
  const authorize: typeof real.authorize = (...args) => {
    gate.calls++;
    return gate.deny ? { allow: false, status: 403, reason: "role" } : real.authorize(...args);
  };
  return { ...real, authorize };
});

const WORKSPACE = "/api/v1/workspace";
const SHARE = "/api/v1/share/:token";
const PLATFORM = "/api/v1/platform";
const VERSION = `${WORKSPACE}/videos/versions/:versionId`;

const each = (url: string, ...methods: string[]) => methods.map((method) => `${method} ${url}`);
const AUTH_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

/** No sign-in: the credential, if any, is in the request (§5.1). */
const PUBLIC = [
  "GET /health",
  "GET /ready",
  // Caddy asks before issuing a certificate for a workspace subdomain.
  "GET /internal/caddy/allow-domain",
  "GET /api/v1/auth/methods",
  ...each("/api/auth", ...AUTH_METHODS),
  ...each("/api/auth/*", ...AUTH_METHODS),
  "GET /api/v1/auth/handoff/consume",
  "POST /api/v1/public/access-requests",
  "POST /api/v1/notifications/unsubscribe/:token",
  "GET /api/v1/invitations/:invitationId",
  `GET ${SHARE}`,
  `POST ${SHARE}/guest`,
  `GET ${SHARE}/hls/:versionId/master.m3u8`,
  `GET ${SHARE}/hls/:versionId/:variantName`,
  `POST ${SHARE}/versions/:versionId/comments`,
  `POST ${SHARE}/versions/:versionId/review`,
  `GET ${SHARE}/versions/:versionId/download`,
  "POST /api/v1/webhooks/billing/:provider",
];

/** Signed in, about the caller's own account only: no tenant resource to authorize. */
const SELF = [
  "GET /api/v1/me",
  "DELETE /api/v1/me",
  "POST /api/v1/me/export",
  "GET /api/v1/me/consents",
  "POST /api/v1/me/consents",
  "POST /api/v1/me/consent",
  "POST /api/v1/auth/handoff",
  "POST /api/v1/invitations/:invitationId/accept",
];

/** The platform console, behind `requirePlatformAdmin` (D17). */
const PLATFORM_ROUTES = [
  `GET ${PLATFORM}/access-requests`,
  `PATCH ${PLATFORM}/access-requests/:requestId`,
  `GET ${PLATFORM}/workspaces`,
  `POST ${PLATFORM}/workspaces`,
  `GET ${PLATFORM}/billing`,
  `PATCH ${PLATFORM}/workspaces/:workspaceId/status`,
  `PATCH ${PLATFORM}/workspaces/:workspaceId/settings`,
  `GET ${PLATFORM}/workspaces/:workspaceId/billing`,
  `POST ${PLATFORM}/workspaces/:workspaceId/billing/invoices`,
  `POST ${PLATFORM}/workspaces/:workspaceId/billing/run-grace-check`,
];

/** Answer 410 to everyone and read nothing, until review requests replace them. */
const GONE = [`POST ${VERSION}/review`];

/**
 * Tenant routes on `authorize`, with a request (as workspace A's owner) that
 * reaches the check. `url` is relative to `/api/v1/workspace`.
 */
const TENANT: Record<string, { url: string; payload?: object }> = {
  // Reviews, comments and share links.
  [`GET ${WORKSPACE}/portal`]: { url: "/portal" },
  [`GET ${VERSION}`]: { url: "/videos/versions/version-a" },
  [`GET ${VERSION}/download`]: { url: "/videos/versions/version-a/download" },
  [`GET ${VERSION}/hls/master.m3u8`]: { url: "/videos/versions/version-a/hls/master.m3u8" },
  [`GET ${VERSION}/hls/:variantName`]: { url: "/videos/versions/version-a/hls/720p.m3u8" },
  [`GET ${VERSION}/sprites.vtt`]: { url: "/videos/versions/version-a/sprites.vtt" },
  [`POST ${VERSION}/comments`]: {
    url: "/videos/versions/version-a/comments",
    payload: { body: "note", timestampMs: 0, frameNumber: 0 },
  },
  [`PATCH ${VERSION}/visibility`]: {
    url: "/videos/versions/version-a/visibility",
    payload: { isClientVisible: false },
  },
  [`PATCH ${VERSION}/download-access`]: {
    url: "/videos/versions/version-a/download-access",
    payload: { clientDownloadEnabled: true },
  },
  [`GET ${WORKSPACE}/share-links`]: { url: "/share-links" },
  [`POST ${WORKSPACE}/share-links`]: { url: "/share-links", payload: { scope: "video", assetId: "asset-a" } },
  [`DELETE ${WORKSPACE}/share-links/:shareLinkId`]: {
    url: "/share-links/link-a",
    payload: { expectedRowVersion: 0 },
  },
  // Videos, deliverables and uploads.
  [`GET ${WORKSPACE}/projects/:projectId/videos`]: { url: "/projects/project-a/videos" },
  [`GET ${WORKSPACE}/projects/:projectId/folders/download`]: { url: "/projects/project-a/folders/download" },
  [`POST ${WORKSPACE}/videos/upload/initiate`]: {
    url: "/videos/upload/initiate",
    payload: { projectId: "project-a", title: "Cut", fileName: "cut.mp4", fileSizeBytes: 1 },
  },
  [`POST ${WORKSPACE}/videos/upload/:reservationId/parts`]: {
    url: "/videos/upload/reservation-a/parts",
    payload: { partNumbers: [1] },
  },
  [`POST ${WORKSPACE}/videos/upload/:reservationId/complete`]: {
    url: "/videos/upload/reservation-a/complete",
    payload: { parts: [{ partNumber: 1, eTag: "etag" }] },
  },
  [`POST ${WORKSPACE}/videos/upload/:reservationId/abort`]: { url: "/videos/upload/reservation-a/abort" },
  [`PATCH ${WORKSPACE}/videos/assets/:assetId`]: { url: "/videos/assets/asset-a", payload: { title: "Taken" } },
  [`DELETE ${WORKSPACE}/videos/assets/:assetId`]: { url: "/videos/assets/asset-a" },
  [`POST ${WORKSPACE}/videos/assets/:assetId/archive`]: {
    url: "/videos/assets/asset-a/archive",
    payload: { expectedRowVersion: 0 },
  },
  [`DELETE ${VERSION}`]: { url: "/videos/versions/version-a" },
  // Routes that grant access.
  [`POST ${WORKSPACE}/projects/:projectId/claim`]: { url: "/projects/project-a/claim" },
  [`PUT ${WORKSPACE}/projects/:projectId/member-assignments`]: {
    url: "/projects/project-a/member-assignments",
    payload: { memberId: "member-a", assigned: true },
  },
  [`PUT ${WORKSPACE}/projects/:projectId/client-access`]: {
    url: "/projects/project-a/client-access",
    payload: { memberId: "member-a", granted: true },
  },
  [`POST ${WORKSPACE}/tasks`]: { url: "/tasks", payload: { projectId: "project-a", title: "New" } },
  [`PATCH ${WORKSPACE}/tasks/:taskId`]: { url: "/tasks/task-a", payload: { title: "Taken", expectedRowVersion: 0 } },
  [`POST ${WORKSPACE}/invitations`]: {
    url: "/invitations",
    payload: { email: "new@starship.test", role: "editor" },
  },
  [`PATCH ${WORKSPACE}/members/:memberId/role`]: {
    url: "/members/member-a/role",
    payload: { role: "editor" },
  },
  [`DELETE ${WORKSPACE}/members/:memberId`]: { url: "/members/member-a" },
  [`PUT ${WORKSPACE}/members/:memberId/client-access`]: {
    url: "/members/member-a/client-access",
    payload: { projectIds: [] },
  },
  [`GET ${WORKSPACE}/invitations`]: { url: "/invitations" },
  [`DELETE ${WORKSPACE}/invitations/:invitationId`]: { url: "/invitations/invite-a" },
  // Projects and tasks.
  [`GET ${WORKSPACE}/projects`]: { url: "/projects" },
  [`POST ${WORKSPACE}/projects`]: { url: "/projects", payload: { name: "New" } },
  [`GET ${WORKSPACE}/projects/:projectId`]: { url: "/projects/project-a" },
  [`PATCH ${WORKSPACE}/projects/:projectId`]: { url: "/projects/project-a", payload: { name: "Taken" } },
  [`DELETE ${WORKSPACE}/projects/:projectId`]: { url: "/projects/project-a" },
  [`GET ${WORKSPACE}/projects/:projectId/folders`]: { url: "/projects/project-a/folders" },
  [`POST ${WORKSPACE}/projects/:projectId/folders`]: {
    url: "/projects/project-a/folders",
    payload: { name: "New" },
  },
  [`DELETE ${WORKSPACE}/projects/:projectId/folders/:folderId`]: { url: "/projects/project-a/folders/folder-a" },
  [`GET ${WORKSPACE}/projects/:projectId/members`]: { url: "/projects/project-a/members" },
  [`GET ${WORKSPACE}/tasks`]: { url: "/tasks" },
  [`GET ${WORKSPACE}/tasks/kanban`]: { url: "/tasks/kanban" },
  [`GET ${WORKSPACE}/tasks/export.csv`]: { url: "/tasks/export.csv" },
  [`POST ${WORKSPACE}/tasks/:taskId/move`]: {
    url: "/tasks/task-a/move",
    payload: { statusId: "status-a", position: 0, expectedRowVersion: 0 },
  },
  [`DELETE ${WORKSPACE}/tasks/:taskId`]: { url: "/tasks/task-a" },
  [`GET ${WORKSPACE}/workflow-statuses`]: { url: "/workflow-statuses" },
  [`POST ${WORKSPACE}/workflow-statuses`]: {
    url: "/workflow-statuses",
    payload: { label: "Grade", systemCategory: "in_progress", color: "#123456" },
  },
  [`PATCH ${WORKSPACE}/workflow-statuses/:statusId`]: {
    url: "/workflow-statuses/status-a",
    payload: { label: "Taken" },
  },
  [`GET ${WORKSPACE}/custom-fields`]: { url: "/custom-fields" },
  [`POST ${WORKSPACE}/custom-fields`]: {
    url: "/custom-fields",
    payload: { name: "Codec", key: "codec", fieldType: "text" },
  },
  [`GET ${WORKSPACE}/workload`]: { url: "/workload" },
  [`GET ${WORKSPACE}/workload/export.csv`]: { url: "/workload/export.csv" },
  // Billing.
  [`POST ${WORKSPACE}/billing/invoices`]: { url: "/billing/invoices", payload: {} },
  [`POST ${WORKSPACE}/billing/storage`]: { url: "/billing/storage", payload: { gigabytes: 1 } },
};

/**
 * Tenant routes still on the old role checks. Each A5.3b PR moves its routes to
 * `TENANT`; the last one deletes this list. Never add to it.
 */
const PENDING = [
  ...each(`${WORKSPACE}/activity`, "GET"),
  ...each(`${WORKSPACE}/audit-logs`, "GET"),
  ...each(`${WORKSPACE}/billing`, "GET"),
  ...each(`${WORKSPACE}/billing/invoices`, "GET"),
  ...each(`${WORKSPACE}/channels`, "GET", "POST"),
  ...each(`${WORKSPACE}/channels/:channelId/messages`, "GET", "POST"),
  ...each(`${WORKSPACE}/channels/:channelId/read`, "POST"),
  ...each(`${WORKSPACE}/clients`, "GET", "POST"),
  ...each(`${WORKSPACE}/current`, "GET"),
  ...each(`${WORKSPACE}/dashboard/layout`, "GET", "PUT"),
  ...each(`${WORKSPACE}/dms`, "POST"),
  ...each(`${WORKSPACE}/guides`, "GET", "POST"),
  ...each(`${WORKSPACE}/guides/:guideId`, "PATCH"),
  ...each(`${WORKSPACE}/guides/:guideId/read`, "POST"),
  ...each(`${WORKSPACE}/library`, "GET", "POST"),
  ...each(`${WORKSPACE}/library/:resourceId`, "DELETE"),
  ...each(`${WORKSPACE}/members`, "GET"),
  ...each(`${WORKSPACE}/messages/:messageId`, "PATCH", "DELETE"),
  ...each(`${WORKSPACE}/messages/:messageId/pin`, "PATCH"),
  ...each(`${WORKSPACE}/messages/:messageId/reactions`, "POST"),
  ...each(`${WORKSPACE}/notification-preferences`, "GET", "PATCH"),
  ...each(`${WORKSPACE}/notifications`, "GET"),
  ...each(`${WORKSPACE}/notifications/:notificationId/read`, "POST"),
  ...each(`${WORKSPACE}/notifications/read-all`, "POST"),
  ...each(`${WORKSPACE}/payouts/ledger`, "POST"),
  ...each(`${WORKSPACE}/payouts/profiles/:userId`, "PUT"),
  ...each(`${WORKSPACE}/payouts/requests`, "POST"),
  ...each(`${WORKSPACE}/payouts/requests/:requestId`, "PATCH"),
  ...each(`${WORKSPACE}/payouts/settings`, "PATCH"),
  ...each(`${WORKSPACE}/payouts/summary`, "GET"),
  ...each(`${WORKSPACE}/scripts`, "GET", "POST"),
  ...each(`${WORKSPACE}/scripts/:scriptId`, "GET", "PATCH"),
  ...each(`${WORKSPACE}/scripts/:scriptId/approve`, "POST"),
  ...each(`${WORKSPACE}/scripts/:scriptId/comments`, "POST"),
  ...each(`${WORKSPACE}/scripts/:scriptId/comments/:commentId/resolve`, "PATCH"),
  ...each(`${WORKSPACE}/scripts/:scriptId/convert-to-project`, "POST"),
  ...each(`${WORKSPACE}/scripts/:scriptId/versions`, "POST"),
  ...each(`${WORKSPACE}/scripts/:scriptId/versions/:versionId/restore`, "POST"),
  ...each(`${WORKSPACE}/search`, "GET"),
];

/** Throwaway routes that show the check itself works. */
const PROBE = `${WORKSPACE}/probe`;

const domainConfig: DomainConfig = {
  nodeEnv: "test",
  rootDomain: "localhost",
  appDomain: "localhost",
  apiDomain: "localhost",
  realtimeDomain: "localhost",
  appUrl: "http://localhost:3000",
  apiUrl: "http://localhost:4000",
};

beforeAll(async () => {
  await startHarnessWith((app) => {
    app.post(`${PROBE}/unchecked`, async () => ({ done: true }));
    app.post(`${PROBE}/checked`, async (request) => {
      const auth = createAuth({
        db: handle.db,
        secret: "tenant-isolation-test-secret-0123456789",
        baseURL: "http://localhost:4000",
        appURL: "http://localhost:3000",
        rootDomain: "localhost",
        nodeEnv: "test",
        rateLimitEnabled: false,
        sendEmail: async () => undefined,
      });
      const authz = await requireRequestAuthz({ db: handle.db, auth, domainConfig }, request);
      await authz.authorize({ kind: "workspace", id: authz.repo.workspaceId }, "manage_team");
      return { done: true };
    });
  });
}, 60_000);
afterAll(stopHarness);
beforeEach(() => {
  gate.deny = false;
  gate.calls = 0;
});

/** Why a route is not stopped by `authorize`; empty when it is. */
async function unguarded(method: string, url: string, payload?: object): Promise<string[]> {
  gate.deny = true;
  gate.calls = 0;
  const before = await snapshot("a");
  const response = await asOwnerA(method as InjectOptions["method"], url, payload);
  const problems: string[] = [];
  if (gate.calls === 0) problems.push("authorize was not called");
  if (response.statusCode !== 403 || response.json().reason !== "role") {
    problems.push(`answered ${response.statusCode} ${response.body}`);
  }
  if (JSON.stringify(await snapshot("a")) !== JSON.stringify(before)) problems.push("changed the workspace");
  return problems;
}

const registered = () =>
  routes
    .filter((route) => !["HEAD", "OPTIONS"].includes(route.method) && !route.url.startsWith(PROBE))
    .map((route) => `${route.method} ${route.url}`);

describe("route inventory", () => {
  it("lists every route exactly once, and nothing that is gone", () => {
    const listed = [...PUBLIC, ...SELF, ...GONE, ...PLATFORM_ROUTES, ...Object.keys(TENANT), ...PENDING];
    const found = registered();
    expect({
      unlisted: found.filter((route) => !listed.includes(route)).sort(),
      stale: listed.filter((route) => !found.includes(route)).sort(),
      twice: listed.filter((route, index) => listed.indexOf(route) !== index),
    }).toEqual({ unlisted: [], stale: [], twice: [] });
  });

  it.each(Object.entries(TENANT))("%s is stopped by authorize", async (route, request) => {
    expect(await unguarded(route.split(" ")[0]!, request.url, request.payload)).toEqual([]);
  });

  it.each(GONE)("%s answers 410 and nothing else", async () => {
    const response = await asOwnerA("POST", "/videos/versions/nope/review", {});
    expect(response.statusCode).toBe(410);
  });

  it("catches a route that never asks authorize", async () => {
    expect(await unguarded("POST", "/probe/checked", {})).toEqual([]);
    expect(await unguarded("POST", "/probe/unchecked", {})).toContain("authorize was not called");
  });
});
