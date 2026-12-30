/**
 * ROADMAP A2: every route that takes an id is called as the owner of workspace
 * A with the ids of workspace B, and must answer 404 (ARCHITECTURE §5.3).
 *
 * The routes come from the server itself. A new route with a path parameter
 * fails this suite until it is listed in `TENANT_ROUTES` or, with a reason, in
 * `ALLOWLIST`. Ids sent in bodies and queries are covered by
 * `src/tenant-isolation.integration.test.ts`.
 */
import { eq, workspaceMembers } from "@repo/db/testing";
import type { InjectOptions } from "fastify";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  app,
  asOwnerA,
  B_MARK,
  cookie,
  handle,
  routes,
  snapshotB,
  inviteUser,
  PASSWORD,
  startHarness,
  stopHarness,
  ACCESS_A,
  ACCESS_B,
  BOARD_A,
  BOARD_B,
  CARD_A,
  CARD_B,
  EDGE_A,
  EDGE_B,
  SHAPE_B,
  PUBLICATION_A,
  PUBLICATION_B,
  BOARD_VERSION_A,
  BOARD_VERSION_B,
  EXPORT_A,
  EXPORT_B,
  CONTAINER_A,
  FRAME_A,
  FRAME_B,
  IMAGE_A,
  IMAGE_B,
  seedFrameImages,
  CONTAINER_B,
  FILE_A,
  FILE_B,
  RAW_FOLDER_A,
  RAW_FOLDER_B,
  UPLOAD_A,
  UPLOAD_B,
} from "./fixtures.js";

const WORKSPACE = "/api/v1/workspace";

/** Path parameter → the id that workspace B owns, and A's id of the same kind. */
const IDS: Record<string, { a: string; b: string }> = {
  assetId: { a: "asset-a", b: "asset-b" },
  deliverableId: { a: "asset-a", b: "asset-b" },
  invoiceId: { a: "invoice-a", b: "invoice-b" },
  channelId: { a: "channel-a", b: "channel-b" },
  containerId: { a: CONTAINER_A, b: CONTAINER_B },
  commentId: { a: "script-comment-a", b: "script-comment-b" },
  fileId: { a: FILE_A, b: FILE_B },
  folderId: { a: "folder-a", b: "folder-b" },
  guideId: { a: "guide-a", b: "guide-b" },
  invitationId: { a: "invite-a", b: "invite-b" },
  memberId: { a: "member-a", b: "member-b" },
  messageId: { a: "message-a", b: "message-b" },
  notificationId: { a: "notification-a", b: "notification-b" },
  projectId: { a: "project-a", b: "project-b" },
  requestId: { a: "payout-a", b: "payout-b" },
  id: { a: UPLOAD_A, b: UPLOAD_B },
  resourceId: { a: "resource-a", b: "resource-b" },
  scriptId: { a: "script-a", b: "script-b" },
  storyboardId: { a: BOARD_A, b: BOARD_B },
  edgeId: { a: EDGE_A, b: EDGE_B },
  publicationId: { a: PUBLICATION_A, b: PUBLICATION_B },
  frameId: { a: FRAME_A, b: FRAME_B },
  imageId: { a: IMAGE_A, b: IMAGE_B },
  exportId: { a: EXPORT_A, b: EXPORT_B },
  shareLinkId: { a: "link-a", b: "link-b" },
  statusId: { a: "status-a", b: "status-b" },
  taskId: { a: "task-a", b: "task-b" },
  versionId: { a: "version-a", b: "version-b" },
};

/** Parameters that are not one of the above on a particular route. */
const ROUTE_IDS: Record<string, Record<string, { a: string; b: string }>> = {
  [`${WORKSPACE}/scripts/:scriptId/versions/:versionId/restore`]: {
    versionId: { a: "script-version-a", b: "script-version-b" },
  },
  ...Object.fromEntries(
    ["", "/diff", "/reviewer-candidates", "/visibility", "/review-requests", "/comments", "/mention-candidates"].map((path) => [
      `${WORKSPACE}/script-versions/:versionId${path}`,
      { versionId: { a: "script-version-a", b: "script-version-b" } },
    ]),
  ),
  ...Object.fromEntries(
    ["", "/reviewer-candidates", "/visibility", "/download-access", "/review-requests", "/comments"].map((path) => [
      `${WORKSPACE}/storyboard-versions/:versionId${path}`,
      { versionId: { a: BOARD_VERSION_A, b: BOARD_VERSION_B } },
    ]),
  ),
  [`${WORKSPACE}/portal/storyboard-versions/:versionId`]: { versionId: { a: BOARD_VERSION_A, b: BOARD_VERSION_B } },
  // Filled in with user ids once the workspaces are seeded.
  [`${WORKSPACE}/payouts/profiles/:userId`]: { userId: { a: "", b: "" } },
};

for (const url of ["", "/move", "/restore"]) {
  ROUTE_IDS[`${WORKSPACE}/projects/:projectId/raw/folders/:folderId${url}`] = { folderId: { a: RAW_FOLDER_A, b: RAW_FOLDER_B } };
}
ROUTE_IDS[`${WORKSPACE}/access-requests/:requestId/decision`] = { requestId: { a: ACCESS_A, b: ACCESS_B } };

/** Not ids of anything: any value will do. */
const PLAIN_PARAMS: Record<string, string> = { variantName: "720p.m3u8" };

/**
 * Every tenant route with a path parameter, with a body that passes validation,
 * so that the request reaches the lookup instead of stopping at 400.
 */
const TENANT_ROUTES: Record<string, object | undefined> = {
  [`GET ${WORKSPACE}/billing/invoices/:invoiceId`]: undefined,
  [`GET ${WORKSPACE}/billing/invoices/:invoiceId/receipt`]: undefined,
  [`POST ${WORKSPACE}/billing/invoices/:invoiceId/checkout`]: { provider: "stripe" },
  [`GET ${WORKSPACE}/channels/:channelId/messages`]: undefined,
  [`POST ${WORKSPACE}/channels/:channelId/messages`]: { body: "Taken" },
  [`POST ${WORKSPACE}/channels/:channelId/read`]: {},
  [`PATCH ${WORKSPACE}/channels/:channelId`]: { name: "Taken" },
  [`POST ${WORKSPACE}/channels/:channelId/archive`]: undefined,
  [`GET ${WORKSPACE}/channels/:channelId/mention-candidates`]: undefined,
  [`GET ${WORKSPACE}/portal/channels/:channelId/messages`]: undefined,
  [`POST ${WORKSPACE}/portal/channels/:channelId/messages`]: { body: "Taken" },
  [`GET ${WORKSPACE}/portal/channels/:channelId/mention-candidates`]: undefined,
  [`POST ${WORKSPACE}/portal/channels/:channelId/read`]: {},
  [`PATCH ${WORKSPACE}/portal/messages/:messageId`]: { body: "Taken" },
  [`DELETE ${WORKSPACE}/portal/messages/:messageId`]: undefined,
  [`POST ${WORKSPACE}/portal/messages/:messageId/reactions`]: { emoji: "👍" },
  [`PATCH ${WORKSPACE}/messages/:messageId`]: { body: "Taken" },
  [`DELETE ${WORKSPACE}/messages/:messageId`]: undefined,
  [`POST ${WORKSPACE}/messages/:messageId/reactions`]: { emoji: "👍" },
  [`PATCH ${WORKSPACE}/messages/:messageId/pin`]: { pinned: true },
  [`PATCH ${WORKSPACE}/guides/:guideId`]: { title: "Taken" },
  [`POST ${WORKSPACE}/guides/:guideId/read`]: undefined,
  [`DELETE ${WORKSPACE}/library/:resourceId`]: undefined,
  [`POST ${WORKSPACE}/notifications/:notificationId/read`]: undefined,
  [`POST ${WORKSPACE}/inbox/:notificationId/read`]: { read: true },
  [`POST ${WORKSPACE}/inbox/:notificationId/archive`]: undefined,
  [`GET ${WORKSPACE}/team-dashboard/:userId`]: undefined,
  [`PUT ${WORKSPACE}/payouts/profiles/:userId`]: {
    rateMode: "per_deliverable",
    rateCents: 100,
  },
  [`PATCH ${WORKSPACE}/payouts/requests/:requestId`]: { status: "approved", expectedRowVersion: 0 },
  [`GET ${WORKSPACE}/projects/:projectId/folders`]: undefined,
  [`POST ${WORKSPACE}/projects/:projectId/folders`]: { name: "Taken" },
  [`DELETE ${WORKSPACE}/projects/:projectId/folders/:folderId`]: undefined,
  [`PATCH ${WORKSPACE}/videos/assets/:assetId`]: { title: "Taken" },
  [`POST ${WORKSPACE}/videos/assets/:assetId/archive`]: { expectedRowVersion: 0 },
  [`POST ${WORKSPACE}/videos/assets/:assetId/unarchive`]: { expectedRowVersion: 0 },
  [`POST ${WORKSPACE}/deliverables/:deliverableId/deliver`]: { expectedRowVersion: 0 },
  [`PUT ${WORKSPACE}/deliverables/:deliverableId/payable-editor`]: { userId: null, expectedRowVersion: 0 },
  [`GET ${WORKSPACE}/projects/:projectId/files`]: undefined,
  [`GET ${WORKSPACE}/projects/:projectId/files/:fileId/download`]: undefined,
  [`GET ${WORKSPACE}/projects/:projectId/raw`]: undefined,
  [`GET ${WORKSPACE}/projects/:projectId/edited`]: undefined,
  [`POST ${WORKSPACE}/projects/:projectId/videos/plan`]: { name: "Taken" },
  [`POST ${WORKSPACE}/projects/:projectId/raw/folders`]: { name: "Taken" },
  [`PATCH ${WORKSPACE}/projects/:projectId/raw/folders/:folderId`]: { name: "Taken", expectedRowVersion: 0 },
  [`POST ${WORKSPACE}/projects/:projectId/raw/folders/:folderId/move`]: { parentId: null, expectedRowVersion: 0 },
  [`DELETE ${WORKSPACE}/projects/:projectId/raw/folders/:folderId`]: undefined,
  [`PATCH ${WORKSPACE}/projects/:projectId/raw/files/:fileId`]: { name: "Taken", expectedRowVersion: 0 },
  [`DELETE ${WORKSPACE}/projects/:projectId/raw/files/:fileId`]: undefined,
  [`GET ${WORKSPACE}/projects/:projectId/raw/files/:fileId/download`]: undefined,
  [`GET ${WORKSPACE}/projects/:projectId/raw/files/:fileId/playback`]: undefined,
  [`GET ${WORKSPACE}/projects/:projectId/raw/manifest`]: undefined,
  [`POST ${WORKSPACE}/projects/:projectId/raw/files/download-links`]: { fileIds: [FILE_B] },
  [`POST ${WORKSPACE}/projects/:projectId/raw/files/move`]: { files: [{ id: FILE_B, expectedRowVersion: 0 }], folderId: null },
  [`PUT ${WORKSPACE}/projects/:projectId/raw/assignments`]: { targets: [{ kind: "file", id: FILE_B }], add: ["member-b"] },
  [`GET ${WORKSPACE}/projects/:projectId/raw/assignees`]: undefined,
  [`GET ${WORKSPACE}/projects/:projectId/members`]: undefined,
  [`GET ${WORKSPACE}/projects/:projectId/workspace`]: undefined,
  [`PUT ${WORKSPACE}/projects/:projectId/placement`]: { containerId: null, expectedContainerId: null },
  [`PATCH ${WORKSPACE}/hierarchy/containers/:containerId`]: { name: "Taken", expectedRowVersion: 0 },
  [`POST ${WORKSPACE}/hierarchy/containers/:containerId/move`]: { parentId: null, expectedRowVersion: 0 },
  [`DELETE ${WORKSPACE}/hierarchy/containers/:containerId`]: undefined,
  [`PUT ${WORKSPACE}/projects/:projectId/member-assignments`]: {
    memberId: "member-a",
    assigned: true,
  },
  [`PUT ${WORKSPACE}/projects/:projectId/client-access`]: {
    memberId: "member-a",
    granted: true,
  },
  [`GET ${WORKSPACE}/projects/:projectId`]: undefined,
  [`PATCH ${WORKSPACE}/projects/:projectId`]: { name: "Taken" },
  [`DELETE ${WORKSPACE}/projects/:projectId`]: undefined,
  [`POST ${WORKSPACE}/projects/:projectId/claim`]: undefined,
  [`GET ${WORKSPACE}/projects/:projectId/canvas`]: undefined,
  [`POST ${WORKSPACE}/projects/:projectId/canvas/items`]: { items: [{ kind: "note", noteText: "Planted", x: 0, y: 0, width: 100, height: 100 }] },
  [`PATCH ${WORKSPACE}/projects/:projectId/canvas/items`]: { items: [{ id: CARD_B, expectedRowVersion: 0, x: 9 }] },
  [`DELETE ${WORKSPACE}/projects/:projectId/canvas/items`]: { ids: [CARD_B] },
  [`GET ${WORKSPACE}/projects/:projectId/canvas/shapes`]: undefined,
  [`POST ${WORKSPACE}/projects/:projectId/canvas/shapes`]: { shapes: [{ kind: "line", color: "ink", width: "thin", from: [0, 0], to: [1, 1] }] },
  [`PATCH ${WORKSPACE}/projects/:projectId/canvas/shapes`]: { shapes: [{ id: SHAPE_B, expectedRowVersion: 0, z: 1 }] },
  [`DELETE ${WORKSPACE}/projects/:projectId/canvas/shapes`]: { shapes: [{ id: SHAPE_B, expectedRowVersion: 0 }] },
  [`POST ${WORKSPACE}/projects/:projectId/canvas/shapes/restore`]: { shapes: [{ id: SHAPE_B, expectedRowVersion: 0 }] },
  [`POST ${WORKSPACE}/projects/:projectId/canvas/edges`]: { fromItemId: CARD_B, toItemId: CARD_A },
  [`PATCH ${WORKSPACE}/projects/:projectId/canvas/edges/:edgeId`]: { expectedRowVersion: 0, label: "Taken" },
  [`DELETE ${WORKSPACE}/projects/:projectId/canvas/edges/:edgeId`]: undefined,
  [`GET ${WORKSPACE}/projects/:projectId/canvas/publications/preview`]: undefined,
  [`POST ${WORKSPACE}/projects/:projectId/canvas/publications`]: {},
  [`POST ${WORKSPACE}/projects/:projectId/canvas/publications/:publicationId/withdraw`]: undefined,
  [`GET ${WORKSPACE}/projects/:projectId/canvas/comments`]: undefined,
  [`POST ${WORKSPACE}/projects/:projectId/canvas/comments`]: { body: "Taken" },
  [`GET ${WORKSPACE}/canvas-publications/:publicationId/comments`]: undefined,
  [`POST ${WORKSPACE}/canvas-publications/:publicationId/comments`]: { body: "Taken" },
  [`GET ${WORKSPACE}/portal/projects/:projectId/canvas`]: undefined,
  [`GET ${WORKSPACE}/storyboards/:storyboardId`]: undefined,
  [`PATCH ${WORKSPACE}/storyboards/:storyboardId`]: { title: "Taken", expectedRowVersion: 0 },
  [`DELETE ${WORKSPACE}/storyboards/:storyboardId`]: undefined,
  [`POST ${WORKSPACE}/storyboards/:storyboardId/archive`]: { expectedRowVersion: 0 },
  [`POST ${WORKSPACE}/storyboards/:storyboardId/unarchive`]: { expectedRowVersion: 0 },
  [`GET ${WORKSPACE}/storyboards/:storyboardId/frames`]: undefined,
  [`POST ${WORKSPACE}/storyboards/:storyboardId/frames`]: { caption: "Planted" },
  [`PATCH ${WORKSPACE}/storyboards/:storyboardId/frames/:frameId`]: { caption: "Taken", expectedRowVersion: 0 },
  [`DELETE ${WORKSPACE}/storyboards/:storyboardId/frames/:frameId`]: undefined,
  [`POST ${WORKSPACE}/storyboards/:storyboardId/frames/:frameId/reorder`]: { afterId: null, beforeId: null, expectedRowVersion: 0 },
  [`POST ${WORKSPACE}/storyboards/:storyboardId/images`]: { contentType: "image/png", size: 1 },
  [`POST ${WORKSPACE}/storyboards/:storyboardId/images/:imageId/complete`]: undefined,
  [`GET ${WORKSPACE}/projects/:projectId/storyboards`]: undefined,
  [`PUT ${WORKSPACE}/storyboards/:storyboardId/frames/:frameId/links`]: { script: null, taskId: null, deliverableId: null, expectedRowVersion: 0 },
  [`POST ${WORKSPACE}/storyboards/:storyboardId/frames/:frameId/task`]: { expectedRowVersion: 0 },
  [`GET ${WORKSPACE}/storyboards/:storyboardId/versions`]: undefined,
  [`POST ${WORKSPACE}/storyboards/:storyboardId/versions`]: { label: "Taken" },
  [`GET ${WORKSPACE}/storyboards/:storyboardId/comments`]: undefined,
  [`POST ${WORKSPACE}/storyboards/:storyboardId/exports`]: { versionId: "00000000-0000-4000-8000-0000000000e7", layout: 4 },
  [`GET ${WORKSPACE}/storyboards/:storyboardId/shot-list.csv`]: undefined,
  [`GET ${WORKSPACE}/storyboard-exports/:exportId`]: undefined,
  [`POST ${WORKSPACE}/storyboards/:storyboardId/comments`]: { body: "Taken" },
  [`GET ${WORKSPACE}/storyboard-versions/:versionId`]: undefined,
  [`GET ${WORKSPACE}/portal/storyboard-versions/:versionId`]: undefined,
  [`GET ${WORKSPACE}/storyboard-versions/:versionId/comments`]: undefined,
  [`POST ${WORKSPACE}/storyboard-versions/:versionId/comments`]: { body: "Taken" },
  [`GET ${WORKSPACE}/storyboard-versions/:versionId/reviewer-candidates`]: undefined,
  [`PATCH ${WORKSPACE}/storyboard-versions/:versionId/visibility`]: { isClientVisible: true, expectedRowVersion: 0 },
  [`PATCH ${WORKSPACE}/storyboard-versions/:versionId/download-access`]: { clientDownloadEnabled: true, expectedRowVersion: 0 },
  [`POST ${WORKSPACE}/storyboard-versions/:versionId/review-requests`]: { stage: "internal", reviewers: [{ userId: "user-a" }], expectedRowVersion: 0 },
  [`POST ${WORKSPACE}/projects/:projectId/storyboards`]: { title: "Planted" },
  [`GET ${WORKSPACE}/scripts/:scriptId`]: undefined,
  [`PATCH ${WORKSPACE}/scripts/:scriptId`]: { title: "Taken" },
  [`DELETE ${WORKSPACE}/scripts/:scriptId`]: undefined,
  [`PUT ${WORKSPACE}/scripts/:scriptId/access`]: { visibility: "workspace", userIds: [], expectedRowVersion: 0 },
  [`POST ${WORKSPACE}/scripts/:scriptId/archive`]: { expectedRowVersion: 0 },
  [`POST ${WORKSPACE}/scripts/:scriptId/unarchive`]: { expectedRowVersion: 0 },
  [`GET ${WORKSPACE}/scripts/:scriptId/versions`]: undefined,
  [`GET ${WORKSPACE}/script-versions/:versionId`]: undefined,
  [`GET ${WORKSPACE}/script-versions/:versionId/diff`]: undefined,
  [`GET ${WORKSPACE}/script-versions/:versionId/reviewer-candidates`]: undefined,
  [`GET ${WORKSPACE}/script-versions/:versionId/comments`]: undefined,
  [`POST ${WORKSPACE}/script-versions/:versionId/comments`]: { body: "Taken" },
  [`PATCH ${WORKSPACE}/script-versions/:versionId/visibility`]: { isClientVisible: true, expectedRowVersion: 0 },
  [`POST ${WORKSPACE}/script-versions/:versionId/review-requests`]: {
    stage: "internal",
    reviewers: [{ userId: "user-a" }],
    expectedRowVersion: 0,
  },
  [`POST ${WORKSPACE}/scripts/:scriptId/versions`]: { label: "Taken" },
  [`POST ${WORKSPACE}/scripts/:scriptId/versions/:versionId/restore`]: undefined,
  [`POST ${WORKSPACE}/scripts/:scriptId/comments`]: { blockId: "intro", body: "Taken" },
  [`PATCH ${WORKSPACE}/scripts/:scriptId/comments/:commentId/resolve`]: undefined,
  [`POST ${WORKSPACE}/scripts/:scriptId/approve`]: { decision: "approved" },
  [`POST ${WORKSPACE}/scripts/:scriptId/convert-to-project`]: { idempotencyKey: "tenant-fuzz-key" },
  [`DELETE ${WORKSPACE}/share-links/:shareLinkId`]: { expectedRowVersion: 0 },
  [`GET ${WORKSPACE}/share-links/:shareLinkId`]: undefined,
  [`GET ${WORKSPACE}/share-links/:shareLinkId/url`]: undefined,
  [`PATCH ${WORKSPACE}/share-links/:shareLinkId`]: { expectedRowVersion: 0, label: "x" },
  [`POST ${WORKSPACE}/videos/versions/:versionId/review-requests`]: {
    stage: "internal",
    reviewers: [{ userId: "user-a" }],
    expectedRowVersion: 0,
  },
  [`POST ${WORKSPACE}/videos/versions/:versionId/send-to-client`]: { expectedRowVersion: 0, guestEmails: ["guest@client.test"] },
  [`POST ${WORKSPACE}/review-requests/:requestId/decisions`]: { decision: "approve" },
  [`POST ${WORKSPACE}/access-requests/:requestId/decision`]: { decision: "approve", expectedRowVersion: 0 },
  [`POST ${WORKSPACE}/review-requests/:requestId/cancel`]: { expectedRowVersion: 0 },
  [`PATCH ${WORKSPACE}/review-requests/:requestId/reviewers`]: {
    remove: ["seat-a"],
    expectedRowVersion: 0,
  },
  [`GET ${WORKSPACE}/tasks/:taskId/comments`]: undefined,
  [`GET ${WORKSPACE}/tasks/:taskId/mention-candidates`]: undefined,
  [`GET ${WORKSPACE}/scripts/:scriptId/mention-candidates`]: undefined,
  [`GET ${WORKSPACE}/script-versions/:versionId/mention-candidates`]: undefined,
  [`GET ${WORKSPACE}/videos/versions/:versionId/mention-candidates`]: undefined,
  [`POST ${WORKSPACE}/tasks/:taskId/comments`]: { body: "Planted" },
  [`PATCH ${WORKSPACE}/tasks/:taskId`]: { title: "Taken" },
  [`GET ${WORKSPACE}/tasks/kanban/columns/:statusId`]: undefined,
  [`POST ${WORKSPACE}/tasks/:taskId/transition`]: { toStatusId: "status-a", expectedRowVersion: 0 },
  [`POST ${WORKSPACE}/tasks/:taskId/reorder`]: { beforeId: null, afterId: null },
  [`DELETE ${WORKSPACE}/tasks/:taskId`]: undefined,
  [`GET ${WORKSPACE}/projects/:projectId/videos`]: undefined,
  [`GET ${WORKSPACE}/projects/:projectId/folders/download`]: undefined,
  [`POST ${WORKSPACE}/uploads/:id/sign`]: { method: "POST", key: `workspaces/b/uploads/${UPLOAD_B}/original` },
  [`POST ${WORKSPACE}/uploads/:id/started`]: { uploadId: "mpu" },
  [`GET ${WORKSPACE}/uploads/:id`]: undefined,
  [`POST ${WORKSPACE}/uploads/:id/complete`]: {},
  [`POST ${WORKSPACE}/uploads/:id/abort`]: undefined,
  [`PATCH ${WORKSPACE}/videos/versions/:versionId/visibility`]: { isClientVisible: false, expectedRowVersion: 0 },
  [`GET ${WORKSPACE}/videos/versions/:versionId`]: undefined,
  [`GET ${WORKSPACE}/videos/versions/:versionId/comments`]: undefined,
  [`GET ${WORKSPACE}/videos/versions/:versionId/reviewer-candidates`]: undefined,
  [`GET ${WORKSPACE}/videos/versions/:versionId/download`]: undefined,
  [`PATCH ${WORKSPACE}/videos/versions/:versionId/download-access`]: {
    clientDownloadEnabled: true,
    expectedRowVersion: 0,
  },
  [`GET ${WORKSPACE}/videos/versions/:versionId/hls/master.m3u8`]: undefined,
  [`GET ${WORKSPACE}/videos/versions/:versionId/hls/:variantName`]: undefined,
  [`GET ${WORKSPACE}/videos/versions/:versionId/sprites.vtt`]: undefined,
  [`POST ${WORKSPACE}/videos/versions/:versionId/comments`]: {
    body: "Taken",
    frame: 0,
  },
  [`POST ${WORKSPACE}/comments/:commentId/resolve`]: {},
  [`POST ${WORKSPACE}/comments/:commentId/reopen`]: {},
  [`POST ${WORKSPACE}/comments/:commentId/discuss`]: { body: "Taken" },
  [`PATCH ${WORKSPACE}/comments/:commentId/audience`]: { audience: "internal" },
  [`DELETE ${WORKSPACE}/videos/assets/:assetId`]: undefined,
  [`GET ${WORKSPACE}/projects/:projectId/deleted`]: undefined,
  [`POST ${WORKSPACE}/videos/assets/:assetId/restore`]: undefined,
  [`POST ${WORKSPACE}/videos/versions/:versionId/restore`]: undefined,
  [`POST ${WORKSPACE}/projects/:projectId/raw/files/:fileId/restore`]: undefined,
  [`POST ${WORKSPACE}/projects/:projectId/raw/folders/:folderId/restore`]: undefined,
  [`POST ${WORKSPACE}/hierarchy/containers/:containerId/restore`]: undefined,
  [`POST ${WORKSPACE}/projects/:projectId/restore`]: undefined,
  [`DELETE ${WORKSPACE}/videos/versions/:versionId`]: undefined,
  [`PATCH ${WORKSPACE}/workflow-statuses/:statusId`]: { label: "Taken" },
  [`DELETE ${WORKSPACE}/invitations/:invitationId`]: undefined,
  [`PATCH ${WORKSPACE}/members/:memberId/role`]: { role: "editor" },
  [`DELETE ${WORKSPACE}/members/:memberId`]: undefined,
  [`PUT ${WORKSPACE}/members/:memberId/client-access`]: { projectIds: [] },
};

/** Required query strings, so that the request reaches the lookup too. */
const QUERIES: Record<string, string> = {
  [`DELETE ${WORKSPACE}/hierarchy/containers/:containerId`]: "?expectedRowVersion=0",
  [`DELETE ${WORKSPACE}/projects/:projectId/raw/folders/:folderId`]: "?expectedRowVersion=0",
  [`DELETE ${WORKSPACE}/projects/:projectId/raw/files/:fileId`]: "?expectedRowVersion=0",
  [`DELETE ${WORKSPACE}/scripts/:scriptId`]: "?expectedRowVersion=0",
  [`DELETE ${WORKSPACE}/storyboards/:storyboardId`]: "?expectedRowVersion=0",
  [`DELETE ${WORKSPACE}/projects/:projectId/canvas/edges/:edgeId`]: "?expectedRowVersion=0",
  [`DELETE ${WORKSPACE}/storyboards/:storyboardId/frames/:frameId`]: "?expectedRowVersion=0",
  [`GET ${WORKSPACE}/script-versions/:versionId/diff`]: "?against=script-version-a",
  [`GET ${WORKSPACE}/script-versions/:versionId/reviewer-candidates`]: "?stage=internal",
  [`GET ${WORKSPACE}/storyboard-versions/:versionId/reviewer-candidates`]: "?stage=internal",
  [`GET ${WORKSPACE}/videos/versions/:versionId/reviewer-candidates`]: "?stage=internal",
};

/** Routes that do not answer 404 to another workspace's id, and why. */
const ALLOWLIST: { reason: string; routes: string[] }[] = [
  {
    reason:
      "Public: the share token is the credential and there is no tenant context. " +
      "Tested below: an unknown token is 404 and a token reaches only its own workspace.",
    routes: [
      "GET /api/v1/share/:token",
      "POST /api/v1/share/:token/guest",
      "POST /api/v1/share/:token/verification",
      "POST /api/v1/share/:token/verification/confirm",
      "GET /api/v1/share/:token/hls/:versionId/master.m3u8",
      "GET /api/v1/share/:token/hls/:versionId/:variantName",
      "POST /api/v1/share/:token/versions/:versionId/comments",
      "POST /api/v1/share/:token/script-versions/:versionId/comments",
      "POST /api/v1/share/:token/storyboard-versions/:versionId/comments",
      "POST /api/v1/share/:token/storyboard-versions/:versionId/exports",
      "GET /api/v1/share/:token/storyboard-exports/:exportId",
      "POST /api/v1/share/:token/review-requests/:requestId/decisions",
      "GET /api/v1/share/:token/versions/:versionId/download",
    ],
  },
  {
    reason: "`:scope` is the name of a list, not an id: the row is the caller's own in the workspace of the request.",
    routes: [`GET ${WORKSPACE}/me/view-preferences/:scope`, `PUT ${WORKSPACE}/me/view-preferences/:scope`],
  },
  {
    reason: "Public: unsubscribe links are followed from email; the token is the credential.",
    routes: ["GET /api/v1/notifications/unsubscribe/:token", "POST /api/v1/notifications/unsubscribe/:token"],
  },
  {
    reason:
      "Addressed to a person who is not a member yet, so the invitation id is the " +
      "credential. Accepting also requires the invited, verified email.",
    routes: [
      "GET /api/v1/invitations/:invitationId",
      "POST /api/v1/invitations/:invitationId/accept",
    ],
  },
  {
    reason:
      "Platform console (D17): refused with 403 for everyone who is not a platform " +
      "admin, whether or not the id exists.",
    routes: [
      "PATCH /api/v1/platform/access-requests/:requestId",
      "PATCH /api/v1/platform/workspaces/:workspaceId/status",
      "PATCH /api/v1/platform/workspaces/:workspaceId/settings",
      "GET /api/v1/platform/workspaces/:workspaceId/billing",
      "POST /api/v1/platform/workspaces/:workspaceId/billing/invoices",
      "GET /api/v1/platform/workspaces/:workspaceId/billing/preview",
      "PATCH /api/v1/platform/workspaces/:workspaceId/billing/automation",
      "POST /api/v1/platform/workspaces/:workspaceId/billing/setup-invoice",
      "POST /api/v1/platform/workspaces/:workspaceId/billing/attempts/:attemptId/resolve",
      "POST /api/v1/platform/workspaces/:workspaceId/billing/run-grace-check",
      "POST /api/v1/platform/workspaces/:workspaceId/billing/invoices/:invoiceId/record-payment",
      "POST /api/v1/platform/workspaces/:workspaceId/billing/invoices/:invoiceId/void",
      "POST /api/v1/platform/workspaces/:workspaceId/billing/invoices/:invoiceId/extend-grace",
      "POST /api/v1/platform/workspaces/:workspaceId/setup-fee",
      "POST /api/v1/platform/workspaces/:workspaceId/owner-invitation/resend",
    ],
  },
  {
    reason:
      "Asking for access answers 202 for every project id, so nothing is disclosed (B2c). " +
      "Tested below: another workspace's project stores nothing.",
    routes: [`POST ${WORKSPACE}/projects/:projectId/access-requests`],
  },
  {
    reason: "Public webhook; `:provider` is a provider name, not an id.",
    routes: ["POST /api/v1/webhooks/billing/:provider"],
  },
];

const allowed = ALLOWLIST.flatMap((entry) => entry.routes);

beforeAll(async () => {
  await startHarness();
  await seedFrameImages();
}, 60_000);
afterAll(stopHarness);

async function userIdOf(workspace: "a" | "b"): Promise<string> {
  const [member] = await handle.db
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.id, `member-${workspace}`));
  return member!.userId;
}

/** The url for a route, taking each parameter from the chosen workspace. */
async function fill(url: string, owner: (name: string, index: number) => "a" | "b") {
  const params = [...url.matchAll(/:(\w+)/g)].map((match) => match[1]!);
  let filled = url;
  for (const [index, name] of params.entries()) {
    const workspace = owner(name, index);
    const value =
      name === "userId"
        ? await userIdOf(workspace)
        : (PLAIN_PARAMS[name] ?? (ROUTE_IDS[url]?.[name] ?? IDS[name])?.[workspace]);
    if (!value) throw new Error(`No id for :${name} in ${url}`);
    filled = filled.replace(`:${name}`, value);
  }
  return { url: filled, params: params.filter((name) => !(name in PLAIN_PARAMS)) };
}

async function expectNotFound(route: string, url: string) {
  const method = route.split(" ")[0] as InjectOptions["method"];
  const before = await snapshotB();
  const response = await asOwnerA(method, url.slice(WORKSPACE.length) + (QUERIES[route] ?? ""), TENANT_ROUTES[route]);
  expect(response.statusCode, `${method} ${url} → ${response.body}`).toBe(404);
  expect(response.body).not.toContain(B_MARK);
  expect(await snapshotB()).toEqual(before);
}

describe("every route with an id", () => {
  it("is either fuzzed or allowlisted, and nothing listed is stale", () => {
    expect(routes.length).toBeGreaterThan(0);
    const registered = routes
      .filter((route) => route.url.includes(":") && !["HEAD", "OPTIONS"].includes(route.method))
      .map((route) => `${route.method} ${route.url}`)
      .sort();
    const listed = [...Object.keys(TENANT_ROUTES), ...allowed].sort();
    expect({
      unlisted: registered.filter((route) => !listed.includes(route)),
      stale: listed.filter((route) => !registered.includes(route)),
    }).toEqual({ unlisted: [], stale: [] });
  });

  it.each(Object.keys(TENANT_ROUTES))("%s is 404 for workspace B's ids", async (route) => {
    const path = route.split(" ")[1]!;
    const { url, params } = await fill(path, () => "b");
    await expectNotFound(route, url);

    // A parent of A's own must not open a child of B's.
    if (params.length > 1) {
      await expectNotFound(route, (await fill(path, (_name, i) => (i === 0 ? "a" : "b"))).url);
    }
  });
});

describe("ids of workspace B in a query or a body", () => {
  it("are unknown to the hierarchy", async () => {
    const before = await snapshotB();
    const attempts: [NonNullable<InjectOptions["method"]>, string, object?][] = [
      ["GET", `/hierarchy/nodes?parentId=${CONTAINER_B}`],
      ["GET", "/hierarchy/nodes?clientId=client-b"],
      ["POST", "/hierarchy/containers", { parentId: CONTAINER_B, name: "Taken" }],
      ["POST", "/hierarchy/containers", { clientId: "client-b", name: "Taken" }],
      ["POST", `/hierarchy/containers/${CONTAINER_A}/move`, { parentId: CONTAINER_B, expectedRowVersion: 0 }],
      ["PUT", "/projects/project-a/placement", { containerId: CONTAINER_B, expectedContainerId: null }],
      ["POST", "/projects", { name: "Taken", containerId: CONTAINER_B }],
      ["GET", `/projects/project-a/raw?folderId=${RAW_FOLDER_B}`],
      ["GET", `/projects/project-a/raw/manifest?folderId=${RAW_FOLDER_B}`],
      ["POST", "/projects/project-a/raw/folders", { parentId: RAW_FOLDER_B, name: "Taken" }],
      ["POST", `/projects/project-a/raw/folders/${RAW_FOLDER_A}/move`, { parentId: RAW_FOLDER_B, expectedRowVersion: 0 }],
      ["POST", "/projects/project-a/raw/files/move", { files: [{ id: FILE_A, expectedRowVersion: 0 }], folderId: RAW_FOLDER_B }],
      ["POST", "/uploads", { intent: "project_file", projectId: "project-a", fileName: "a.mov", size: 1, rawFolderId: RAW_FOLDER_B }],
      ["POST", "/projects/project-a/raw/files/move", { files: [{ id: FILE_B, expectedRowVersion: 0 }], folderId: null }],
      ["PUT", "/projects/project-a/raw/assignments", { targets: [{ kind: "folder", id: RAW_FOLDER_B }], add: ["member-a"] }],
      ["PUT", "/projects/project-a/raw/assignments", { targets: [{ kind: "file", id: FILE_B }], remove: ["member-b"] }],
    ];
    for (const [method, url, payload] of attempts) {
      const response = await app.inject({
        method,
        url: `${WORKSPACE}${url}`,
        headers: { origin: "http://localhost:3000", "x-workspace-slug": "studio-a", cookie, "idempotency-key": randomUUID() },
        ...(payload ? { payload } : {}),
      });
      expect(response.statusCode, `${method} ${url} → ${response.body}`).toBe(404);
      expect(response.body).not.toContain(B_MARK);
    }
    expect(await snapshotB()).toEqual(before);
  });

  it("get no link and no name in a batch, as an id that is nowhere", async () => {
    const before = await snapshotB();
    const response = await asOwnerA("POST", "/projects/project-a/raw/files/download-links", { fileIds: [FILE_B, "nowhere"] });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({ expiresInSeconds: 300, files: [{ id: FILE_B, denied: "not_found" }, { id: "nowhere", denied: "not_found" }] });
    expect(await snapshotB()).toEqual(before);
  });
});

describe("allowlisted routes", () => {
  const call = (method: InjectOptions["method"], url: string, payload?: object) =>
    app.inject({ method, url, ...(payload ? { payload } : {}) });

  it("gives nothing for an unknown share or unsubscribe token", async () => {
    for (const [method, url] of [
      ["GET", "/api/v1/share/nope"],
      ["POST", "/api/v1/notifications/unsubscribe/nope"],
    ] as const) {
      const response = await call(method, url, method === "POST" ? {} : undefined);
      expect(response.statusCode, `${method} ${url} → ${response.body}`).toBe(404);
    }
  });

  it("does not let one workspace's share token reach another's version", async () => {
    const guest = await call("POST", "/api/v1/share/token-a/guest", {
      name: "Sam",
      email: "sam@client.test",
    });
    const headers = { cookie: String(guest.headers["set-cookie"]).split(";")[0]! };
    const before = await snapshotB();
    const base = "/api/v1/share/token-a";
    // The link may comment and download, so another workspace's version is simply missing.
    const attempts: [InjectOptions["method"], string, object?][] = [
      ["GET", `${base}/hls/version-b/master.m3u8`],
      ["GET", `${base}/hls/version-b/720p.m3u8`],
      ["POST", `${base}/versions/version-b/comments`, { body: "x", frame: 0 }],
      ["POST", `${base}/script-versions/script-version-b/comments`, { body: "x" }],
      ["POST", `${base}/storyboard-versions/${BOARD_VERSION_B}/comments`, { body: "x" }],
      ["POST", `${base}/storyboard-versions/${BOARD_VERSION_B}/exports`, { layout: 4 }],
      ["GET", `${base}/storyboard-exports/${EXPORT_B}`],
      ["GET", `${base}/versions/version-b/download`],
    ];
    for (const [method, url, payload] of attempts) {
      const response = await app.inject({
        method,
        url,
        headers,
        ...(payload ? { payload } : {}),
      });
      expect(response.statusCode, `${method} ${url} → ${response.body}`).toBe(404);
      expect(response.body).not.toContain(B_MARK);
    }
    expect(await snapshotB()).toEqual(before);
  });

  it("answers an access request for another workspace's project like any other, and stores nothing", async () => {
    const headers = { origin: "http://localhost:3000", "x-workspace-slug": "studio-a" };
    const { userId } = await inviteUser({ email: "cutter@starship.test", name: "Cutter", headers });
    await handle.db.insert(workspaceMembers).values({ id: "member-editor", workspaceId: "a", userId, role: "editor" });
    const signIn = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers,
      payload: { email: "cutter@starship.test", password: PASSWORD },
    });
    const editorCookie = [signIn.headers["set-cookie"] ?? []].flat().map((c) => c.split(";")[0]).join("; ");
    const before = await snapshotB();
    const response = await app.inject({
      method: "POST",
      url: `${WORKSPACE}/projects/project-b/access-requests`,
      headers: { ...headers, cookie: editorCookie, "idempotency-key": "00000000-0000-4000-8000-00000000f0f0" },
      payload: {},
    });
    expect([response.statusCode, response.json()]).toEqual([202, { status: "received" }]);
    expect(await snapshotB()).toEqual(before);
  });

  it("does not let another account accept an invitation it was not sent", async () => {
    const before = await snapshotB();
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/invitations/invite-b/accept",
      headers: { cookie },
      payload: { consent: { granted: true, policyVersion: "2026-11" } },
    });
    // Someone else's invitation is the same 404 as an unknown id (A9.1).
    expect(response.statusCode, response.body).toBe(404);
    expect(await snapshotB()).toEqual(before);
  });

  it("refuses the platform console to a workspace owner", async () => {
    const before = await snapshotB();
    const attempts: [string, object][] = [
      ["/api/v1/platform/access-requests/anything", { status: "approved" }],
      ["/api/v1/platform/workspaces/b/status", { status: "suspended", expectedRowVersion: 0 }],
      ["/api/v1/platform/workspaces/b/settings", { payoutsEnabled: true }],
    ];
    for (const [url, payload] of attempts) {
      const response = await app.inject({ method: "PATCH", url, headers: { cookie }, payload });
      expect(response.statusCode, `${url} → ${response.body}`).toBe(403);
    }
    for (const [method, path, payload] of [
      ["GET", "billing", undefined],
      ["POST", "billing/invoices", { amountCents: 100 }],
      ["POST", "billing/run-grace-check", undefined],
      ["POST", "billing/invoices/anything/record-payment", { method: "cash" }],
      ["POST", "billing/invoices/anything/void", { reason: "x" }],
      ["POST", "billing/invoices/anything/extend-grace", { until: new Date(Date.now() + 30 * 86_400_000).toISOString() }],
      ["POST", "setup-fee", { status: "paid", expectedRowVersion: 0 }],
      ["POST", "owner-invitation/resend", {}],
    ] as const) {
      const url = `/api/v1/platform/workspaces/b/${path}`;
      const response = await app.inject({ method, url, headers: { cookie }, payload });
      expect(response.statusCode, `${url} → ${response.body}`).toBe(403);
    }
    expect(await snapshotB()).toEqual(before);
  });
});
