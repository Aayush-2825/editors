/**
 * Every registered route says who may call it (ARCHITECTURE §5.1). A tenant
 * route has to be stopped by `authorize`: with it forced to deny, the route
 * answers that denial and changes nothing. A new route fails this suite until
 * it is listed, and a listed tenant route fails until it asks `authorize`.
 *
 * It also says what each route that changes something does in a locked workspace
 * (§5.7): refused, unless `OPEN_WHEN_LOCKED` names it and why.
 */
import { createAuth } from "@repo/auth";
import type { FastifyRequest, InjectOptions } from "fastify";
import { randomUUID } from "node:crypto";
import {
  deliverables,
  eq,
  projectContainers,
  projectFiles,
  projects,
  rawFolders,
  versions,
  workspaceMembers,
  workspaces,
} from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCESS_A, asOwnerA, BOARD_A, BOARD_VERSION_A, CARD_A, EDGE_A, EXPORT_A, PUBLICATION_A, SHAPE_A, CONTAINER_A, FILE_A, FRAME_A, IMAGE_A, RAW_FOLDER_A, handle, routes, ownerPool, seedFrameImages, snapshot, startHarnessWith, stopHarness, UPLOAD_A } from "../test/fixtures.js";
import type { DomainConfig } from "./lib/domain.js";
import { requireRequestAuthz } from "./middleware/authz.js";

const gate = vi.hoisted(() => ({ deny: false, locked: false, calls: 0 }));

vi.mock("@repo/authz", async (importOriginal) => {
  const real = await importOriginal<typeof import("@repo/authz")>();
  const authorize: typeof real.authorize = (...args) => {
    gate.calls++;
    if (gate.deny) return { allow: false, status: 403, reason: "role" };
    const decision = real.authorize(...args);
    // In a locked workspace: as if the caller's role and the row's state were in order, so that
    // what answers is the lock. `read_only` comes last in `authorize`, behind both.
    if (!gate.locked || decision.allow || decision.reason === "read_only") return decision;
    if (decision.reason === "not_found") return decision;
    return real.READ_ONLY_ALLOWED.has(args[2]) ? { allow: true } : { allow: false, status: 403, reason: "read_only" };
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
  "POST /api/v1/auth/handoff/consume",
  "POST /api/v1/public/access-requests",
  "GET /api/v1/notifications/unsubscribe/:token",
  "POST /api/v1/notifications/unsubscribe/:token",
  "GET /api/v1/invitations/:invitationId",
  `GET ${SHARE}`,
  `POST ${SHARE}/guest`,
  `POST ${SHARE}/verification`,
  `POST ${SHARE}/verification/confirm`,
  `GET ${SHARE}/hls/:versionId/master.m3u8`,
  `GET ${SHARE}/hls/:versionId/:variantName`,
  `POST ${SHARE}/versions/:versionId/comments`,
  `POST ${SHARE}/script-versions/:versionId/comments`,
  `POST ${SHARE}/storyboard-versions/:versionId/comments`,
  `POST ${SHARE}/storyboard-versions/:versionId/exports`,
  `GET ${SHARE}/storyboard-exports/:exportId`,
  // A guest decision needs the code entered in this session (D10).
  `POST ${SHARE}/review-requests/:requestId/decisions`,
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
  `GET ${PLATFORM}/workspaces/:workspaceId/billing/preview`,
  `PATCH ${PLATFORM}/workspaces/:workspaceId/billing/automation`,
  `POST ${PLATFORM}/workspaces/:workspaceId/billing/setup-invoice`,
  `POST ${PLATFORM}/workspaces/:workspaceId/billing/attempts/:attemptId/resolve`,
  `GET ${PLATFORM}/billing/attention`,
  `PATCH ${PLATFORM}/workspaces/:workspaceId/status`,
  `PATCH ${PLATFORM}/workspaces/:workspaceId/settings`,
  `GET ${PLATFORM}/workspaces/:workspaceId/billing`,
  `POST ${PLATFORM}/workspaces/:workspaceId/billing/invoices`,
  `POST ${PLATFORM}/workspaces/:workspaceId/billing/run-grace-check`,
  `POST ${PLATFORM}/workspaces/:workspaceId/billing/invoices/:invoiceId/record-payment`,
  `POST ${PLATFORM}/workspaces/:workspaceId/billing/invoices/:invoiceId/void`,
  `POST ${PLATFORM}/workspaces/:workspaceId/billing/invoices/:invoiceId/extend-grace`,
  `POST ${PLATFORM}/workspaces/:workspaceId/setup-fee`,
  `POST ${PLATFORM}/workspaces/:workspaceId/owner-invitation/resend`,
];

/** One deleted item of each kind in workspace "a", for the restore routes to find. */
const GONE = {
  video: "gone-video",
  version: "gone-version",
  file: "00000000-0000-4000-8000-0000000000f9",
  folder: "00000000-0000-4000-8000-0000000000e9",
  container: "00000000-0000-4000-8000-0000000000d9",
  project: "gone-project",
};
/**
 * Tenant routes on `authorize`, with a request (as workspace A's owner) that
 * reaches the check. `url` is relative to `/api/v1/workspace`.
 */
const TENANT: Record<string, { url: string; payload?: object }> = {
  // Reviews, comments and share links.
  [`GET ${WORKSPACE}/portal`]: { url: "/portal" },
  [`GET ${WORKSPACE}/portal/scripts`]: { url: "/portal/scripts" },
  [`GET ${WORKSPACE}/portal/storyboards`]: { url: "/portal/storyboards" },
  [`GET ${WORKSPACE}/me/view-preferences/:scope`]: { url: "/me/view-preferences/tasks" },
  [`PUT ${WORKSPACE}/me/view-preferences/:scope`]: { url: "/me/view-preferences/tasks", payload: { lens: "list" } },
  [`GET ${VERSION}`]: { url: "/videos/versions/version-a" },
  [`GET ${VERSION}/comments`]: { url: "/videos/versions/version-a/comments" },
  [`GET ${VERSION}/mention-candidates`]: { url: "/videos/versions/version-a/mention-candidates" },
  [`GET ${WORKSPACE}/tasks/:taskId/mention-candidates`]: { url: "/tasks/task-a/mention-candidates" },
  [`GET ${WORKSPACE}/scripts/:scriptId/mention-candidates`]: { url: "/scripts/script-a/mention-candidates" },
  [`GET ${WORKSPACE}/script-versions/:versionId/mention-candidates`]: { url: "/script-versions/script-version-a/mention-candidates" },
  [`GET ${VERSION}/reviewer-candidates`]: { url: "/videos/versions/version-a/reviewer-candidates?stage=internal" },
  [`GET ${VERSION}/download`]: { url: "/videos/versions/version-a/download" },
  [`GET ${VERSION}/hls/master.m3u8`]: { url: "/videos/versions/version-a/hls/master.m3u8" },
  [`GET ${VERSION}/hls/:variantName`]: { url: "/videos/versions/version-a/hls/720p.m3u8" },
  [`GET ${VERSION}/sprites.vtt`]: { url: "/videos/versions/version-a/sprites.vtt" },
  [`POST ${VERSION}/comments`]: {
    url: "/videos/versions/version-a/comments",
    payload: { body: "note", frame: 0 },
  },
  [`POST ${WORKSPACE}/comments/:commentId/resolve`]: { url: "/comments/comment-a-client/resolve", payload: {} },
  [`POST ${WORKSPACE}/comments/:commentId/reopen`]: { url: "/comments/comment-a-client/reopen", payload: {} },
  [`POST ${WORKSPACE}/comments/:commentId/discuss`]: { url: "/comments/comment-a-client/discuss", payload: { body: "note" } },
  [`PATCH ${WORKSPACE}/comments/:commentId/audience`]: { url: "/comments/comment-a-client/audience", payload: { audience: "internal" } },
  [`PATCH ${VERSION}/visibility`]: {
    url: "/videos/versions/version-a/visibility",
    payload: { isClientVisible: false, expectedRowVersion: 0 },
  },
  [`PATCH ${VERSION}/download-access`]: {
    url: "/videos/versions/version-a/download-access",
    payload: { clientDownloadEnabled: true, expectedRowVersion: 0 },
  },
  [`POST ${VERSION}/review-requests`]: {
    url: "/videos/versions/version-a/review-requests",
    payload: { stage: "internal", reviewers: [{ userId: "user-a" }], expectedRowVersion: 0 },
  },
  [`POST ${VERSION}/send-to-client`]: {
    url: "/videos/versions/version-a/send-to-client",
    payload: { expectedRowVersion: 0, guestEmails: ["guest@client.test"] },
  },
  [`POST ${WORKSPACE}/review-requests/:requestId/decisions`]: {
    url: "/review-requests/request-a/decisions",
    payload: { decision: "approve" },
  },
  [`POST ${WORKSPACE}/review-requests/:requestId/cancel`]: {
    url: "/review-requests/request-a/cancel",
    payload: { expectedRowVersion: 0 },
  },
  [`PATCH ${WORKSPACE}/review-requests/:requestId/reviewers`]: {
    url: "/review-requests/request-a/reviewers",
    payload: { remove: ["seat-a"], expectedRowVersion: 0 },
  },
  [`GET ${WORKSPACE}/review-queue`]: { url: "/review-queue?view=needs_review" },
  [`GET ${WORKSPACE}/share-links`]: { url: "/share-links" },
  [`POST ${WORKSPACE}/share-links`]: { url: "/share-links", payload: { scope: "video", assetId: "asset-a" } },
  [`GET ${WORKSPACE}/share-links/:shareLinkId`]: { url: "/share-links/link-a" },
  [`GET ${WORKSPACE}/share-links/:shareLinkId/url`]: { url: "/share-links/link-a/url" },
  [`PATCH ${WORKSPACE}/share-links/:shareLinkId`]: { url: "/share-links/link-a", payload: { expectedRowVersion: 0, label: "x" } },
  [`DELETE ${WORKSPACE}/share-links/:shareLinkId`]: {
    url: "/share-links/link-a",
    payload: { expectedRowVersion: 0 },
  },
  // Videos, deliverables and uploads.
  [`GET ${WORKSPACE}/projects/:projectId/videos`]: { url: "/projects/project-a/videos" },
  [`GET ${WORKSPACE}/projects/:projectId/folders/download`]: { url: "/projects/project-a/folders/download" },
  [`POST ${WORKSPACE}/uploads`]: {
    url: "/uploads",
    payload: {
      intent: "new_deliverable",
      projectId: "project-a",
      newDeliverableName: "Cut",
      fileName: "cut.mp4",
      size: 1,
      mime: "video/mp4",
    },
  },
  [`POST ${WORKSPACE}/uploads/:id/sign`]: {
    url: `/uploads/${UPLOAD_A}/sign`,
    payload: { method: "POST", key: `workspaces/a/uploads/${UPLOAD_A}/original` },
  },
  [`POST ${WORKSPACE}/uploads/:id/started`]: { url: `/uploads/${UPLOAD_A}/started`, payload: { uploadId: "mpu" } },
  [`GET ${WORKSPACE}/uploads/:id`]: { url: `/uploads/${UPLOAD_A}` },
  [`POST ${WORKSPACE}/uploads/:id/complete`]: { url: `/uploads/${UPLOAD_A}/complete`, payload: {} },
  [`POST ${WORKSPACE}/uploads/:id/abort`]: { url: `/uploads/${UPLOAD_A}/abort` },
  [`PATCH ${WORKSPACE}/videos/assets/:assetId`]: { url: "/videos/assets/asset-a", payload: { title: "Taken" } },
  [`DELETE ${WORKSPACE}/videos/assets/:assetId`]: { url: "/videos/assets/asset-a" },
  [`POST ${WORKSPACE}/deliverables/:deliverableId/deliver`]: {
    url: "/deliverables/asset-a/deliver",
    payload: { expectedRowVersion: 0 },
  },
  [`PUT ${WORKSPACE}/deliverables/:deliverableId/payable-editor`]: {
    url: "/deliverables/asset-a/payable-editor",
    payload: { userId: null, expectedRowVersion: 0 },
  },
  [`POST ${WORKSPACE}/videos/assets/:assetId/archive`]: {
    url: "/videos/assets/asset-a/archive",
    payload: { expectedRowVersion: 0 },
  },
  [`POST ${WORKSPACE}/videos/assets/:assetId/unarchive`]: {
    url: "/videos/assets/asset-a/unarchive",
    payload: { expectedRowVersion: 0 },
  },
  [`DELETE ${VERSION}`]: { url: "/videos/versions/version-a" },
  // Routes that grant access.
  [`POST ${WORKSPACE}/projects/:projectId/access-requests`]: { url: "/projects/project-a/access-requests", payload: {} },
  [`GET ${WORKSPACE}/access-requests`]: { url: "/access-requests" },
  [`POST ${WORKSPACE}/access-requests/:requestId/decision`]: {
    url: `/access-requests/${ACCESS_A}/decision`,
    payload: { decision: "approve", expectedRowVersion: 0 },
  },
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
  [`GET ${WORKSPACE}/tasks/:taskId/comments`]: { url: "/tasks/task-a/comments" },
  [`POST ${WORKSPACE}/tasks/:taskId/comments`]: { url: "/tasks/task-a/comments", payload: { body: "Note" } },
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
  // The hierarchy.
  [`GET ${WORKSPACE}/hierarchy/clients`]: { url: "/hierarchy/clients" },
  [`GET ${WORKSPACE}/hierarchy/nodes`]: { url: "/hierarchy/nodes?clientId=client-a" },
  [`POST ${WORKSPACE}/hierarchy/containers`]: { url: "/hierarchy/containers", payload: { clientId: "client-a", name: "New" } },
  [`PATCH ${WORKSPACE}/hierarchy/containers/:containerId`]: {
    url: `/hierarchy/containers/${CONTAINER_A}`,
    payload: { name: "Taken", expectedRowVersion: 0 },
  },
  [`POST ${WORKSPACE}/hierarchy/containers/:containerId/move`]: {
    url: `/hierarchy/containers/${CONTAINER_A}/move`,
    payload: { parentId: null, expectedRowVersion: 0 },
  },
  [`DELETE ${WORKSPACE}/hierarchy/containers/:containerId`]: { url: `/hierarchy/containers/${CONTAINER_A}?expectedRowVersion=0` },
  [`PUT ${WORKSPACE}/projects/:projectId/placement`]: {
    url: "/projects/project-a/placement",
    payload: { containerId: null, expectedContainerId: null },
  },
  [`GET ${WORKSPACE}/projects/:projectId/workspace`]: { url: "/projects/project-a/workspace" },
  [`GET ${WORKSPACE}/portal/hierarchy`]: { url: "/portal/hierarchy" },
  // Recently deleted.
  [`GET ${WORKSPACE}/deleted`]: { url: "/deleted" },
  [`GET ${WORKSPACE}/projects/:projectId/deleted`]: { url: "/projects/project-a/deleted" },
  [`POST ${WORKSPACE}/videos/assets/:assetId/restore`]: { url: `/videos/assets/${GONE.video}/restore` },
  [`POST ${WORKSPACE}/videos/versions/:versionId/restore`]: { url: `/videos/versions/${GONE.version}/restore` },
  [`POST ${WORKSPACE}/projects/:projectId/raw/files/:fileId/restore`]: { url: `/projects/project-a/raw/files/${GONE.file}/restore` },
  [`POST ${WORKSPACE}/projects/:projectId/raw/folders/:folderId/restore`]: { url: `/projects/project-a/raw/folders/${GONE.folder}/restore` },
  [`POST ${WORKSPACE}/hierarchy/containers/:containerId/restore`]: { url: `/hierarchy/containers/${GONE.container}/restore` },
  [`POST ${WORKSPACE}/projects/:projectId/restore`]: { url: `/projects/${GONE.project}/restore` },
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
  [`GET ${WORKSPACE}/projects/:projectId/files`]: { url: "/projects/project-a/files" },
  [`GET ${WORKSPACE}/projects/:projectId/files/:fileId/download`]: {
    url: `/projects/project-a/files/${FILE_A}/download`,
  },
  [`GET ${WORKSPACE}/projects/:projectId/raw`]: { url: "/projects/project-a/raw" },
  [`POST ${WORKSPACE}/projects/:projectId/raw/folders`]: { url: "/projects/project-a/raw/folders", payload: { name: "New" } },
  [`PATCH ${WORKSPACE}/projects/:projectId/raw/folders/:folderId`]: {
    url: `/projects/project-a/raw/folders/${RAW_FOLDER_A}`,
    payload: { name: "Renamed", expectedRowVersion: 0 },
  },
  [`POST ${WORKSPACE}/projects/:projectId/raw/folders/:folderId/move`]: {
    url: `/projects/project-a/raw/folders/${RAW_FOLDER_A}/move`,
    payload: { parentId: null, expectedRowVersion: 0 },
  },
  [`DELETE ${WORKSPACE}/projects/:projectId/raw/folders/:folderId`]: {
    url: `/projects/project-a/raw/folders/${RAW_FOLDER_A}?expectedRowVersion=0`,
  },
  [`PATCH ${WORKSPACE}/projects/:projectId/raw/files/:fileId`]: {
    url: `/projects/project-a/raw/files/${FILE_A}`,
    payload: { name: "renamed.pdf", expectedRowVersion: 0 },
  },
  [`DELETE ${WORKSPACE}/projects/:projectId/raw/files/:fileId`]: { url: `/projects/project-a/raw/files/${FILE_A}?expectedRowVersion=0` },
  [`POST ${WORKSPACE}/projects/:projectId/raw/files/move`]: {
    url: "/projects/project-a/raw/files/move",
    payload: { files: [{ id: FILE_A, expectedRowVersion: 0 }], folderId: null },
  },
  [`GET ${WORKSPACE}/projects/:projectId/raw/manifest`]: { url: "/projects/project-a/raw/manifest" },
  [`POST ${WORKSPACE}/projects/:projectId/raw/files/download-links`]: {
    url: "/projects/project-a/raw/files/download-links",
    payload: { fileIds: [FILE_A] },
  },
  [`GET ${WORKSPACE}/projects/:projectId/raw/files/:fileId/download`]: { url: `/projects/project-a/raw/files/${FILE_A}/download` },
  [`GET ${WORKSPACE}/projects/:projectId/raw/files/:fileId/playback`]: { url: `/projects/project-a/raw/files/${FILE_A}/playback` },
  [`PUT ${WORKSPACE}/projects/:projectId/raw/assignments`]: {
    url: "/projects/project-a/raw/assignments",
    payload: { targets: [{ kind: "file", id: FILE_A }], add: ["member-a"] },
  },
  [`GET ${WORKSPACE}/projects/:projectId/raw/assignees`]: { url: "/projects/project-a/raw/assignees" },
  [`GET ${WORKSPACE}/projects/:projectId/edited`]: { url: "/projects/project-a/edited" },
  [`POST ${WORKSPACE}/projects/:projectId/videos/plan`]: { url: "/projects/project-a/videos/plan", payload: { name: "New" } },
  [`GET ${WORKSPACE}/projects/:projectId/members`]: { url: "/projects/project-a/members" },
  [`GET ${WORKSPACE}/tasks`]: { url: "/tasks" },
  [`GET ${WORKSPACE}/tasks/kanban`]: { url: "/tasks/kanban" },
  [`GET ${WORKSPACE}/tasks/kanban/columns/:statusId`]: { url: "/tasks/kanban/columns/status-a" },
  [`POST ${WORKSPACE}/tasks/:taskId/transition`]: {
    url: "/tasks/task-a/transition",
    payload: { toStatusId: "status-a", expectedRowVersion: 0 },
  },
  [`POST ${WORKSPACE}/tasks/:taskId/reorder`]: { url: "/tasks/task-a/reorder", payload: { beforeId: null, afterId: null } },
  [`GET ${WORKSPACE}/tasks/export.csv`]: { url: "/tasks/export.csv" },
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
  [`GET ${WORKSPACE}/home`]: { url: "/home" },
  [`GET ${WORKSPACE}/team-dashboard`]: { url: "/team-dashboard" },
  [`GET ${WORKSPACE}/team-dashboard/export.csv`]: { url: "/team-dashboard/export.csv" },
  [`GET ${WORKSPACE}/team-dashboard/:userId`]: { url: "/team-dashboard/user-a" },
  [`GET ${WORKSPACE}/workload`]: { url: "/workload" },
  [`GET ${WORKSPACE}/workload/export.csv`]: { url: "/workload/export.csv" },
  // Billing.
  [`GET ${WORKSPACE}/billing`]: { url: "/billing" },
  [`GET ${WORKSPACE}/billing/invoices`]: { url: "/billing/invoices" },
  [`POST ${WORKSPACE}/billing/invoices`]: { url: "/billing/invoices", payload: {} },
  [`POST ${WORKSPACE}/billing/storage`]: { url: "/billing/storage", payload: { gigabytes: 1 } },
  [`GET ${WORKSPACE}/billing/invoices/:invoiceId`]: { url: "/billing/invoices/invoice-a" },
  [`GET ${WORKSPACE}/billing/invoices/:invoiceId/receipt`]: { url: "/billing/invoices/invoice-a/receipt" },
  [`POST ${WORKSPACE}/billing/invoices/:invoiceId/checkout`]: { url: "/billing/invoices/invoice-a/checkout", payload: { provider: "stripe" } },
  [`PATCH ${WORKSPACE}/billing/profile`]: {
    url: "/billing/profile",
    payload: { legalName: "Aurora Films", address: "1 Quay", country: "IN", taxNumber: "", expectedRowVersion: 0 },
  },
  // Payouts.
  [`GET ${WORKSPACE}/payouts/summary`]: { url: "/payouts/summary" },
  [`PATCH ${WORKSPACE}/payouts/settings`]: { url: "/payouts/settings", payload: { payoutsEnabled: true } },
  [`PUT ${WORKSPACE}/payouts/profiles/:userId`]: {
    url: "/payouts/profiles/user-a",
    payload: { rateMode: "per_task", rateCents: 1, currency: "USD" },
  },
  [`POST ${WORKSPACE}/payouts/ledger`]: {
    url: "/payouts/ledger",
    payload: { editorUserId: "user-a", entryType: "tip", amountCents: 1, currency: "USD", note: "tip" },
  },
  [`POST ${WORKSPACE}/payouts/requests`]: {
    url: "/payouts/requests",
    payload: { amountCents: 1, payoutMethod: "Wise", payoutDetails: "account" },
  },
  [`PATCH ${WORKSPACE}/payouts/requests/:requestId`]: {
    url: "/payouts/requests/payout-a",
    payload: { status: "approved", expectedRowVersion: 0 },
  },
  // Notifications, search and the studio.
  [`GET ${WORKSPACE}/inbox`]: { url: "/inbox?tab=updates" },
  [`GET ${WORKSPACE}/inbox/count`]: { url: "/inbox/count" },
  [`POST ${WORKSPACE}/inbox/:notificationId/read`]: { url: "/inbox/notification-a/read", payload: { read: true } },
  [`POST ${WORKSPACE}/inbox/:notificationId/archive`]: { url: "/inbox/notification-a/archive" },
  [`GET ${WORKSPACE}/notifications`]: { url: "/notifications" },
  [`POST ${WORKSPACE}/notifications/:notificationId/read`]: { url: "/notifications/notification-a/read" },
  [`POST ${WORKSPACE}/notifications/read-all`]: { url: "/notifications/read-all" },
  [`GET ${WORKSPACE}/notification-preferences`]: { url: "/notification-preferences" },
  [`PATCH ${WORKSPACE}/notification-preferences`]: {
    url: "/notification-preferences",
    payload: { emailDailyDigest: false },
  },
  [`GET ${WORKSPACE}/search`]: { url: "/search?q=cut" },
  [`GET ${WORKSPACE}/activity`]: { url: "/activity" },
  [`GET ${WORKSPACE}/current`]: { url: "/current" },
  [`GET ${WORKSPACE}/dashboard/layout`]: { url: "/dashboard/layout" },
  [`PUT ${WORKSPACE}/dashboard/layout`]: {
    url: "/dashboard/layout",
    payload: { root: { props: {} }, content: [] },
  },
  // Team.
  [`GET ${WORKSPACE}/members`]: { url: "/members" },
  [`GET ${WORKSPACE}/clients`]: { url: "/clients" },
  [`POST ${WORKSPACE}/clients`]: { url: "/clients", payload: { name: "New client" } },
  [`GET ${WORKSPACE}/audit-logs`]: { url: "/audit-logs" },
  // Chat, scripts, guides and library.
  [`GET ${WORKSPACE}/channels`]: { url: "/channels" },
  [`POST ${WORKSPACE}/channels`]: { url: "/channels", payload: { kind: "workspace", name: "new" } },
  [`GET ${WORKSPACE}/channels/:channelId/messages`]: { url: "/channels/channel-a/messages" },
  [`POST ${WORKSPACE}/channels/:channelId/messages`]: { url: "/channels/channel-a/messages", payload: { body: "Hi" } },
  [`POST ${WORKSPACE}/channels/:channelId/read`]: { url: "/channels/channel-a/read" },
  [`PATCH ${WORKSPACE}/channels/:channelId`]: { url: "/channels/channel-a", payload: { name: "Taken" } },
  [`POST ${WORKSPACE}/channels/:channelId/archive`]: { url: "/channels/channel-a/archive" },
  [`GET ${WORKSPACE}/channels/:channelId/mention-candidates`]: { url: "/channels/channel-a/mention-candidates" },
  [`GET ${WORKSPACE}/portal/channels`]: { url: "/portal/channels" },
  [`GET ${WORKSPACE}/portal/channels/:channelId/messages`]: { url: "/portal/channels/channel-a/messages" },
  [`POST ${WORKSPACE}/portal/channels/:channelId/messages`]: { url: "/portal/channels/channel-a/messages", payload: { body: "Hi" } },
  [`GET ${WORKSPACE}/portal/channels/:channelId/mention-candidates`]: { url: "/portal/channels/channel-a/mention-candidates" },
  [`POST ${WORKSPACE}/portal/channels/:channelId/read`]: { url: "/portal/channels/channel-a/read" },
  [`PATCH ${WORKSPACE}/portal/messages/:messageId`]: { url: "/portal/messages/message-a", payload: { body: "Taken" } },
  [`DELETE ${WORKSPACE}/portal/messages/:messageId`]: { url: "/portal/messages/message-a" },
  [`POST ${WORKSPACE}/portal/messages/:messageId/reactions`]: { url: "/portal/messages/message-a/reactions", payload: { emoji: "👍" } },
  [`POST ${WORKSPACE}/dms`]: { url: "/dms", payload: { recipientUserId: "user-a" } },
  [`PATCH ${WORKSPACE}/messages/:messageId`]: { url: "/messages/message-a", payload: { body: "Taken" } },
  [`DELETE ${WORKSPACE}/messages/:messageId`]: { url: "/messages/message-a" },
  [`PATCH ${WORKSPACE}/messages/:messageId/pin`]: { url: "/messages/message-a/pin", payload: { pinned: true } },
  [`POST ${WORKSPACE}/messages/:messageId/reactions`]: {
    url: "/messages/message-a/reactions",
    payload: { emoji: "👍" },
  },
  [`GET ${WORKSPACE}/scripts`]: { url: "/scripts" },
  [`POST ${WORKSPACE}/scripts`]: { url: "/scripts", payload: { title: "New" } },
  [`GET ${WORKSPACE}/scripts/:scriptId`]: { url: "/scripts/script-a" },
  [`PATCH ${WORKSPACE}/scripts/:scriptId`]: { url: "/scripts/script-a", payload: { title: "Taken" } },
  [`POST ${WORKSPACE}/scripts/:scriptId/approve`]: {
    url: "/scripts/script-a/approve",
    payload: { decision: "approved" },
  },
  [`POST ${WORKSPACE}/scripts/:scriptId/comments`]: {
    url: "/scripts/script-a/comments",
    payload: { blockId: "intro", body: "note" },
  },
  [`PATCH ${WORKSPACE}/scripts/:scriptId/comments/:commentId/resolve`]: {
    url: "/scripts/script-a/comments/script-comment-a/resolve",
  },
  [`POST ${WORKSPACE}/scripts/:scriptId/convert-to-project`]: {
    url: "/scripts/script-a/convert-to-project",
    payload: { idempotencyKey: "inventory-key" },
  },
  [`POST ${WORKSPACE}/scripts/:scriptId/versions`]: { url: "/scripts/script-a/versions", payload: { label: "v2" } },
  [`POST ${WORKSPACE}/scripts/:scriptId/versions/:versionId/restore`]: {
    url: "/scripts/script-a/versions/script-version-a/restore",
  },
  [`DELETE ${WORKSPACE}/scripts/:scriptId`]: { url: "/scripts/script-a?expectedRowVersion=0" },
  [`PUT ${WORKSPACE}/scripts/:scriptId/access`]: {
    url: "/scripts/script-a/access",
    payload: { visibility: "workspace", userIds: [], expectedRowVersion: 0 },
  },
  [`POST ${WORKSPACE}/scripts/:scriptId/archive`]: { url: "/scripts/script-a/archive", payload: { expectedRowVersion: 0 } },
  [`POST ${WORKSPACE}/scripts/:scriptId/unarchive`]: { url: "/scripts/script-a/unarchive", payload: { expectedRowVersion: 0 } },
  [`GET ${WORKSPACE}/scripts/:scriptId/versions`]: { url: "/scripts/script-a/versions" },
  [`POST ${WORKSPACE}/references/resolve`]: { url: "/references/resolve", payload: { refs: [{ kind: "script", id: "script-a" }] } },
  [`GET ${WORKSPACE}/script-versions/:versionId`]: { url: "/script-versions/script-version-a" },
  [`GET ${WORKSPACE}/script-versions/:versionId/comments`]: { url: "/script-versions/script-version-a/comments" },
  [`POST ${WORKSPACE}/script-versions/:versionId/comments`]: { url: "/script-versions/script-version-a/comments", payload: { body: "Hi" } },
  [`GET ${WORKSPACE}/script-versions/:versionId/reviewer-candidates`]: { url: "/script-versions/script-version-a/reviewer-candidates?stage=internal" },
  [`PATCH ${WORKSPACE}/script-versions/:versionId/visibility`]: {
    url: "/script-versions/script-version-a/visibility",
    payload: { isClientVisible: true, expectedRowVersion: 0 },
  },
  [`POST ${WORKSPACE}/script-versions/:versionId/review-requests`]: {
    url: "/script-versions/script-version-a/review-requests",
    payload: { stage: "internal", reviewers: [{ userId: "user-a" }], expectedRowVersion: 0 },
  },
  [`GET ${WORKSPACE}/script-versions/:versionId/diff`]: { url: "/script-versions/script-version-a/diff?against=script-version-a" },
  [`PUT ${WORKSPACE}/storyboards/:storyboardId/frames/:frameId/links`]: { url: `/storyboards/${BOARD_A}/frames/${FRAME_A}/links`, payload: { script: null, taskId: null, deliverableId: null, expectedRowVersion: 0 } },
  [`POST ${WORKSPACE}/storyboards/:storyboardId/frames/:frameId/task`]: { url: `/storyboards/${BOARD_A}/frames/${FRAME_A}/task`, payload: { expectedRowVersion: 0 } },
  [`GET ${WORKSPACE}/storyboards/:storyboardId/versions`]: { url: `/storyboards/${BOARD_A}/versions` },
  [`POST ${WORKSPACE}/storyboards/:storyboardId/versions`]: { url: `/storyboards/${BOARD_A}/versions`, payload: { label: "New" } },
  [`GET ${WORKSPACE}/storyboards/:storyboardId/comments`]: { url: `/storyboards/${BOARD_A}/comments` },
  [`POST ${WORKSPACE}/storyboards/:storyboardId/exports`]: { url: `/storyboards/${BOARD_A}/exports`, payload: { versionId: BOARD_VERSION_A, layout: 4 } },
  [`GET ${WORKSPACE}/storyboards/:storyboardId/shot-list.csv`]: { url: `/storyboards/${BOARD_A}/shot-list.csv` },
  [`GET ${WORKSPACE}/storyboard-exports/:exportId`]: { url: `/storyboard-exports/${EXPORT_A}` },
  [`POST ${WORKSPACE}/storyboards/:storyboardId/comments`]: { url: `/storyboards/${BOARD_A}/comments`, payload: { body: "Hi" } },
  [`GET ${WORKSPACE}/storyboard-versions/:versionId`]: { url: `/storyboard-versions/${BOARD_VERSION_A}` },
  [`GET ${WORKSPACE}/portal/storyboard-versions/:versionId`]: { url: `/portal/storyboard-versions/${BOARD_VERSION_A}` },
  [`GET ${WORKSPACE}/storyboard-versions/:versionId/comments`]: { url: `/storyboard-versions/${BOARD_VERSION_A}/comments` },
  [`POST ${WORKSPACE}/storyboard-versions/:versionId/comments`]: { url: `/storyboard-versions/${BOARD_VERSION_A}/comments`, payload: { body: "Hi" } },
  [`GET ${WORKSPACE}/storyboard-versions/:versionId/reviewer-candidates`]: { url: `/storyboard-versions/${BOARD_VERSION_A}/reviewer-candidates?stage=internal` },
  [`PATCH ${WORKSPACE}/storyboard-versions/:versionId/visibility`]: { url: `/storyboard-versions/${BOARD_VERSION_A}/visibility`, payload: { isClientVisible: true, expectedRowVersion: 0 } },
  [`PATCH ${WORKSPACE}/storyboard-versions/:versionId/download-access`]: { url: `/storyboard-versions/${BOARD_VERSION_A}/download-access`, payload: { clientDownloadEnabled: true, expectedRowVersion: 0 } },
  [`POST ${WORKSPACE}/storyboard-versions/:versionId/review-requests`]: { url: `/storyboard-versions/${BOARD_VERSION_A}/review-requests`, payload: { stage: "internal", reviewers: [{ userId: "user-a" }], expectedRowVersion: 0 } },
  [`GET ${WORKSPACE}/projects/:projectId/canvas`]: { url: `/projects/project-a/canvas` },
  [`POST ${WORKSPACE}/projects/:projectId/canvas/items`]: { url: `/projects/project-a/canvas/items`, payload: { items: [{ kind: "note", noteText: "New", x: 0, y: 0, width: 100, height: 100 }] } },
  [`PATCH ${WORKSPACE}/projects/:projectId/canvas/items`]: { url: `/projects/project-a/canvas/items`, payload: { items: [{ id: CARD_A, expectedRowVersion: 0, x: 9 }] } },
  [`DELETE ${WORKSPACE}/projects/:projectId/canvas/items`]: { url: `/projects/project-a/canvas/items`, payload: { ids: [CARD_A] } },
  [`GET ${WORKSPACE}/projects/:projectId/canvas/shapes`]: { url: `/projects/project-a/canvas/shapes` },
  [`POST ${WORKSPACE}/projects/:projectId/canvas/shapes`]: { url: `/projects/project-a/canvas/shapes`, payload: { shapes: [{ kind: "line", color: "ink", width: "thin", from: [0, 0], to: [1, 1] }] } },
  [`PATCH ${WORKSPACE}/projects/:projectId/canvas/shapes`]: { url: `/projects/project-a/canvas/shapes`, payload: { shapes: [{ id: SHAPE_A, expectedRowVersion: 0, z: 1 }] } },
  [`DELETE ${WORKSPACE}/projects/:projectId/canvas/shapes`]: { url: `/projects/project-a/canvas/shapes`, payload: { shapes: [{ id: SHAPE_A, expectedRowVersion: 0 }] } },
  [`POST ${WORKSPACE}/projects/:projectId/canvas/shapes/restore`]: { url: `/projects/project-a/canvas/shapes/restore`, payload: { shapes: [{ id: SHAPE_A, expectedRowVersion: 0 }] } },
  [`POST ${WORKSPACE}/projects/:projectId/canvas/edges`]: { url: `/projects/project-a/canvas/edges`, payload: { fromItemId: CARD_A, toItemId: "00000000-0000-4000-8000-0000000000c9" } },
  [`PATCH ${WORKSPACE}/projects/:projectId/canvas/edges/:edgeId`]: { url: `/projects/project-a/canvas/edges/${EDGE_A}`, payload: { expectedRowVersion: 0, label: "x" } },
  [`DELETE ${WORKSPACE}/projects/:projectId/canvas/edges/:edgeId`]: { url: `/projects/project-a/canvas/edges/${EDGE_A}?expectedRowVersion=0` },
  [`GET ${WORKSPACE}/projects/:projectId/canvas/publications/preview`]: { url: `/projects/project-a/canvas/publications/preview` },
  [`POST ${WORKSPACE}/projects/:projectId/canvas/publications`]: { url: `/projects/project-a/canvas/publications`, payload: {} },
  [`POST ${WORKSPACE}/projects/:projectId/canvas/publications/:publicationId/withdraw`]: { url: `/projects/project-a/canvas/publications/${PUBLICATION_A}/withdraw` },
  [`GET ${WORKSPACE}/projects/:projectId/canvas/comments`]: { url: `/projects/project-a/canvas/comments` },
  [`POST ${WORKSPACE}/projects/:projectId/canvas/comments`]: { url: `/projects/project-a/canvas/comments`, payload: { body: "Hi" } },
  [`GET ${WORKSPACE}/canvas-publications/:publicationId/comments`]: { url: `/canvas-publications/${PUBLICATION_A}/comments` },
  [`POST ${WORKSPACE}/canvas-publications/:publicationId/comments`]: { url: `/canvas-publications/${PUBLICATION_A}/comments`, payload: { body: "Hi" } },
  [`GET ${WORKSPACE}/portal/projects/:projectId/canvas`]: { url: `/portal/projects/project-a/canvas` },
  [`GET ${WORKSPACE}/storyboards/:storyboardId`]: { url: `/storyboards/${BOARD_A}` },
  [`PATCH ${WORKSPACE}/storyboards/:storyboardId`]: { url: `/storyboards/${BOARD_A}`, payload: { title: "Taken", expectedRowVersion: 0 } },
  [`DELETE ${WORKSPACE}/storyboards/:storyboardId`]: { url: `/storyboards/${BOARD_A}?expectedRowVersion=0` },
  [`POST ${WORKSPACE}/storyboards/:storyboardId/archive`]: { url: `/storyboards/${BOARD_A}/archive`, payload: { expectedRowVersion: 0 } },
  [`POST ${WORKSPACE}/storyboards/:storyboardId/unarchive`]: { url: `/storyboards/${BOARD_A}/unarchive`, payload: { expectedRowVersion: 0 } },
  [`GET ${WORKSPACE}/storyboards/:storyboardId/frames`]: { url: `/storyboards/${BOARD_A}/frames` },
  [`POST ${WORKSPACE}/storyboards/:storyboardId/frames`]: { url: `/storyboards/${BOARD_A}/frames`, payload: { caption: "Planted" } },
  [`PATCH ${WORKSPACE}/storyboards/:storyboardId/frames/:frameId`]: { url: `/storyboards/${BOARD_A}/frames/${FRAME_A}`, payload: { caption: "Taken", expectedRowVersion: 0 } },
  [`DELETE ${WORKSPACE}/storyboards/:storyboardId/frames/:frameId`]: { url: `/storyboards/${BOARD_A}/frames/${FRAME_A}?expectedRowVersion=0` },
  [`POST ${WORKSPACE}/storyboards/:storyboardId/frames/:frameId/reorder`]: { url: `/storyboards/${BOARD_A}/frames/${FRAME_A}/reorder`, payload: { afterId: null, beforeId: null, expectedRowVersion: 0 } },
  [`POST ${WORKSPACE}/storyboards/:storyboardId/images`]: { url: `/storyboards/${BOARD_A}/images`, payload: { contentType: "image/png", size: 1 } },
  [`POST ${WORKSPACE}/storyboards/:storyboardId/images/:imageId/complete`]: { url: `/storyboards/${BOARD_A}/images/${IMAGE_A}/complete` },
  [`GET ${WORKSPACE}/projects/:projectId/storyboards`]: { url: "/projects/project-a/storyboards" },
  [`POST ${WORKSPACE}/projects/:projectId/storyboards`]: { url: "/projects/project-a/storyboards", payload: { title: "New" } },
  [`GET ${WORKSPACE}/guides`]: { url: "/guides" },
  [`POST ${WORKSPACE}/guides`]: { url: "/guides", payload: { title: "New" } },
  [`PATCH ${WORKSPACE}/guides/:guideId`]: { url: "/guides/guide-a", payload: { title: "Taken" } },
  [`POST ${WORKSPACE}/guides/:guideId/read`]: { url: "/guides/guide-a/read" },
  [`GET ${WORKSPACE}/library`]: { url: "/library" },
  [`POST ${WORKSPACE}/library`]: { url: "/library", payload: { title: "LUT", fileName: "a.cube", url: "https://x.test/a" } },
  [`DELETE ${WORKSPACE}/library/:resourceId`]: { url: "/library/resource-a" },
};

const isWrite = (route: string) => !route.startsWith("GET ");

/**
 * The routes that change something and still work in a workspace locked over a
 * bill (§5.7), each with its reason. A tenant route that is not here must be
 * refused; one of the other three lists must be here or in `OUTSIDE`.
 */
const OPEN_WHEN_LOCKED: Record<string, string> = {
  [`DELETE ${WORKSPACE}/share-links/:shareLinkId`]: "takes access away",
  [`DELETE ${WORKSPACE}/members/:memberId`]: "takes access away",
  [`PUT ${WORKSPACE}/me/view-preferences/:scope`]: "one's own view of a list, nothing of the workspace",
  [`POST ${WORKSPACE}/uploads/:id/sign`]: "one that had started may finish (B7 Q5)",
  [`POST ${WORKSPACE}/uploads/:id/started`]: "one that had started may finish (B7 Q5)",
  [`POST ${WORKSPACE}/uploads/:id/complete`]: "one that had started may finish (B7 Q5)",
  [`POST ${WORKSPACE}/uploads/:id/abort`]: "gives its space back",
  [`POST ${WORKSPACE}/projects/:projectId/raw/files/download-links`]: "downloads stay open",
  [`POST ${WORKSPACE}/storyboards/:storyboardId/exports`]: "taking one's data out stays open",
  [`POST ${WORKSPACE}/billing/invoices`]: "the owner pays",
  [`POST ${WORKSPACE}/billing/storage`]: "the owner pays",
  [`POST ${WORKSPACE}/billing/invoices/:invoiceId/checkout`]: "the owner pays",
  [`PATCH ${WORKSPACE}/billing/profile`]: "what the owner's receipt says",
  [`POST ${WORKSPACE}/inbox/:notificationId/read`]: "the reader's own notices",
  [`POST ${WORKSPACE}/inbox/:notificationId/archive`]: "the reader's own notices",
  [`POST ${WORKSPACE}/notifications/:notificationId/read`]: "the reader's own notices",
  [`POST ${WORKSPACE}/notifications/read-all`]: "the reader's own notices",
  [`PATCH ${WORKSPACE}/notification-preferences`]: "the reader's own notices",
  [`POST ${WORKSPACE}/references/resolve`]: "only reads; a POST for the length of its list",
  [`POST ${WORKSPACE}/channels/:channelId/read`]: "the reader's own mark",
  [`POST ${WORKSPACE}/portal/channels/:channelId/read`]: "the reader's own mark",
  [`POST ${WORKSPACE}/guides/:guideId/read`]: "the reader's own mark",
  // Guests.
  [`POST ${SHARE}/guest`]: "a link behind a passcode cannot be looked at without it",
  [`POST ${SHARE}/verification`]: "signs in, like a session",
  [`POST ${SHARE}/verification/confirm`]: "signs in, like a session",
  [`POST ${SHARE}/storyboard-versions/:versionId/exports`]: "taking one's data out stays open",
  "POST /api/v1/notifications/unsubscribe/:token": "the reader's own notices",
  "POST /api/v1/webhooks/billing/:provider": "a payment lifts the lock",
};

/** Not in the four lists of a workspace's own work: accounts, sign-in, and the console, which locks and unlocks. */
const OUTSIDE = [
  ...each("/api/auth", "POST", "PUT", "PATCH", "DELETE"),
  ...each("/api/auth/*", "POST", "PUT", "PATCH", "DELETE"),
  "POST /api/v1/public/access-requests",
  "DELETE /api/v1/me",
  "POST /api/v1/me/export",
  "POST /api/v1/me/consents",
  "POST /api/v1/me/consent",
  "POST /api/v1/auth/handoff",
  "POST /api/v1/auth/handoff/consume",
  ...PLATFORM_ROUTES.filter(isWrite),
];

/** Refused too, each shown by its own test: these need more than this fixture holds. */
const REFUSED_ELSEWHERE = [
  `POST ${WORKSPACE}/review-requests/:requestId/decisions`, // guest-decisions.integration.test.ts
  `POST ${WORKSPACE}/review-requests/:requestId/cancel`, // guest-decisions.integration.test.ts
  `PATCH ${WORKSPACE}/review-requests/:requestId/reviewers`, // guest-decisions.integration.test.ts
  `POST ${SHARE}/versions/:versionId/comments`, // guest-decisions.integration.test.ts
  `POST ${SHARE}/script-versions/:versionId/comments`, // script-outside.integration.test.ts
  `POST ${SHARE}/storyboard-versions/:versionId/comments`, // storyboard-versions.integration.test.ts
  `POST ${SHARE}/review-requests/:requestId/decisions`, // guest-decisions.integration.test.ts
  "POST /api/v1/invitations/:invitationId/accept", // invitations.integration.test.ts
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

async function seedDeleted(): Promise<void> {
  const gone = { deletedAt: new Date(), purgeAfter: new Date(Date.now() + 86_400_000) };
  const { db } = handle;
  const [owner] = await db.select().from(workspaceMembers).where(eq(workspaceMembers.id, "member-a"));
  const by = owner!.userId;
  await db.insert(projects).values({ id: GONE.project, workspaceId: "a", name: "Gone", ...gone });
  await db.insert(deliverables).values([
    { id: GONE.video, workspaceId: "a", projectId: "project-a", name: "Gone", ...gone },
    { id: "kept-video", workspaceId: "a", projectId: "project-a", name: "Kept" },
  ]);
  await db.insert(versions).values({ id: GONE.version, workspaceId: "a", deliverableId: "kept-video", versionNumber: 1, originalKey: "a/g.mp4", uploadedBy: by, ...gone });
  await db.insert(projectFiles).values({
    id: GONE.file, workspaceId: "a", projectId: "project-a", name: "gone.mov", kind: "raw", mimeType: "video/quicktime", sizeBytes: 1,
    objectKey: `workspaces/a/uploads/${GONE.file}/original`, uploadedBy: by, ...gone,
  });
  await db.insert(rawFolders).values({ id: GONE.folder, workspaceId: "a", projectId: "project-a", depth: 1, name: "Gone", deletionId: "gone-deletion", ...gone });
  await db.insert(projectContainers).values({ id: GONE.container, workspaceId: "a", clientId: null, depth: 1, name: "Gone", ...gone });
}

beforeAll(async () => {
  await startHarnessWith((app) => {
    app.post(`${PROBE}/unchecked`, async () => ({ done: true }));
    const asks = (action: "manage_team" | "view_studio") => async (request: FastifyRequest) => {
      const auth = createAuth({
        db: handle.db,
        secret: "tenant-isolation-test-secret-0123456789",
        baseURL: "http://localhost:4000",
        appURL: "http://localhost:3000",
        rootDomain: "localhost",
        nodeEnv: "test",
        sendEmail: async () => undefined,
      });
      const authz = await requireRequestAuthz({ db: handle.db, auth, domainConfig }, request);
      await authz.authorize({ kind: "workspace", id: authz.repo.workspaceId }, action);
      return { done: true };
    };
    app.post(`${PROBE}/checked`, asks("manage_team"));
    app.post(`${PROBE}/viewer`, asks("view_studio"));
  });
  await seedDeleted();
  await seedFrameImages();
}, 60_000);
afterAll(stopHarness);
beforeEach(() => {
  gate.deny = false;
  gate.locked = false;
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

/** Every row of every table that carries workspace A's id, as one digest per table. */
async function everything(): Promise<Record<string, string>> {
  const { rows: tables } = await ownerPool().query<{ name: string }>(
    `SELECT c.table_name AS name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
      WHERE c.table_schema = 'public' AND c.column_name = 'workspace_id' AND t.table_type = 'BASE TABLE' ORDER BY 1`,
  );
  const digest = (name: string, where: string) => `SELECT '${name}' AS name, md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS digest FROM "${name}" t WHERE ${where}`;
  const { rows } = await ownerPool().query<{ name: string; digest: string }>(
    [digest("workspaces", "id = 'a'"), ...tables.map(({ name }) => digest(name, "workspace_id = 'a'"))].join(" UNION ALL "),
  );
  expect(rows.length).toBeGreaterThan(50);
  return Object.fromEntries(rows.map((row) => [row.name, row.digest]));
}

/** What a write does in workspace A while it is locked: its status, its reason if refused, and whether anything changed. */
async function whileLocked(method: string, url: string, payload?: object) {
  gate.locked = true;
  const before = await everything();
  const response = await asOwnerA(method as InjectOptions["method"], url, payload, { "idempotency-key": randomUUID() });
  const body = (response.body ? response.json() : {}) as { reason?: string };
  return {
    status: response.statusCode,
    ...(response.statusCode === 403 ? { reason: body.reason } : {}),
    changed: Object.entries(await everything()).flatMap(([table, digest]) => (before[table] === digest ? [] : [table])),
  };
}

describe("route inventory", () => {
  it("lists every route exactly once, and nothing that is gone", () => {
    const listed = [...PUBLIC, ...SELF, ...PLATFORM_ROUTES, ...Object.keys(TENANT)];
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

  it("catches a route that never asks authorize", async () => {
    expect(await unguarded("POST", "/probe/checked", {})).toEqual([]);
    expect(await unguarded("POST", "/probe/unchecked", {})).toContain("authorize was not called");
  });
});

describe("in a locked workspace", () => {
  const setStatus = (status: "active" | "read_only") =>
    handle.db.update(workspaces).set({ status, lockSource: status === "active" ? null : "overdue" }).where(eq(workspaces.id, "a"));
  beforeAll(() => setStatus("read_only"));
  afterAll(() => setStatus("active"));

  const writes = Object.entries(TENANT).filter(([route]) => isWrite(route));
  const refused = writes.filter(([route]) => !OPEN_WHEN_LOCKED[route] && !REFUSED_ELSEWHERE.includes(route));

  it("every route that changes something is in one class, and no class names one that is gone", () => {
    const listed = [...refused.map(([route]) => route), ...REFUSED_ELSEWHERE, ...Object.keys(OPEN_WHEN_LOCKED), ...OUTSIDE];
    const found = registered().filter(isWrite);
    expect({
      unclassified: found.filter((route) => !listed.includes(route)).sort(),
      stale: listed.filter((route) => !found.includes(route)).sort(),
      twice: listed.filter((route, index) => listed.indexOf(route) !== index),
    }).toEqual({ unclassified: [], stale: [], twice: [] });
  });

  it.each(refused)("%s is refused and changes nothing", async (route, request) => {
    expect(await whileLocked(route.split(" ")[0]!, request.url, request.payload)).toEqual({ status: 403, reason: "read_only", changed: [] });
  });

  // The routes whose body decides what they do, by their other branch.
  it.each<[string, string, object]>([
    ["PATCH", "/payouts/requests/payout-a", { status: "rejected", rejectionReason: "No", expectedRowVersion: 0 }],
    ["POST", "/projects/project-a/raw/folders", { name: "New", parentId: RAW_FOLDER_A }],
    ["PUT", "/projects/project-a/member-assignments", { memberId: "member-a", assigned: false }],
    ["PUT", "/projects/project-a/client-access", { memberId: "member-a", granted: false }],
  ])("%s %s with %j is refused and changes nothing", async (method, url, payload) => {
    expect(await whileLocked(method, url, payload)).toEqual({ status: 403, reason: "read_only", changed: [] });
  });

  it("the others are not stopped by the lock", async () => {
    const answers: Record<string, number> = {};
    for (const [route, request] of writes.filter(([name]) => OPEN_WHEN_LOCKED[name])) {
      answers[route.replace(WORKSPACE, "")] = (await whileLocked(route.split(" ")[0]!, request.url, request.payload)).status;
    }
    // 409: a last owner, no provider key. 503 and 500: this fixture's storage was asked, or has none.
    expect(answers).toMatchInlineSnapshot(`
      {
        "DELETE /members/:memberId": 409,
        "DELETE /share-links/:shareLinkId": 200,
        "PATCH /billing/profile": 200,
        "PATCH /notification-preferences": 200,
        "POST /billing/invoices": 201,
        "POST /billing/invoices/:invoiceId/checkout": 201,
        "POST /billing/storage": 409,
        "POST /channels/:channelId/read": 200,
        "POST /guides/:guideId/read": 200,
        "POST /inbox/:notificationId/archive": 200,
        "POST /inbox/:notificationId/read": 200,
        "POST /notifications/:notificationId/read": 200,
        "POST /notifications/read-all": 200,
        "POST /portal/channels/:channelId/read": 403,
        "POST /projects/:projectId/raw/files/download-links": 500,
        "POST /references/resolve": 200,
        "POST /storyboards/:storyboardId/exports": 202,
        "POST /uploads/:id/abort": 200,
        "POST /uploads/:id/complete": 503,
        "POST /uploads/:id/sign": 500,
        "POST /uploads/:id/started": 503,
        "PUT /me/view-preferences/:scope": 200,
      }
    `);
  });

  it("catches a write that forgot to ask, or asked for something one may still do", async () => {
    expect(await whileLocked("POST", "/probe/unchecked", {})).toMatchObject({ status: 200 });
    expect(await whileLocked("POST", "/probe/viewer", {})).toMatchObject({ status: 200 });
    expect(await whileLocked("POST", "/probe/checked", {})).toMatchObject({ status: 403, reason: "read_only" });
  });
});
