import { createAuth, createRedisClient, type SendAuthEmailFn } from "@repo/auth";
import {
  and,
  clientProjectAccess,
  comments,
  versions,
  clients,
  createDb,
  editorLedgerEntries,
  eq,
  generateId,
  inArray,
  invitations,
  projects,
  sessions,
  shareLinks,
  users,
  workspaceMembers,
  workspaces,
  testDatabaseUrls,
} from "@repo/db/testing";
import type { StorageClient } from "@repo/storage";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApiServer } from "./app.js";
import type { DomainConfig } from "./lib/domain.js";
import { hashShareToken } from "./routes/share-links.js";
import { toAuthRedisAdapter } from "./services/redis-adapter.js";
import { createWorkspaceSlugCache } from "./services/workspace-cache.js";

const DATABASE_URL =
  testDatabaseUrls().runtime;
const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";
const TEST_SECRET = "test-better-auth-secret-minimum-32-chars-long";
const runTag = `p3-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

function extractCookies(setCookieHeader: string | string[] | undefined): string {
  if (!setCookieHeader) return "";
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  return list
    .map((entry) => entry.split(";")[0]?.trim() ?? "")
    .filter(Boolean)
    .join("; ");
}

const deletedKeys: string[] = [];

function createMockStorage(): StorageClient {
  return {
    bucket: "test-bucket",
    async createMultipartUpload() {
      return { uploadId: "mock-upload-1" };
    },
    async presignUploadPart(objectKey, _uploadId, partNumber) {
      return `https://mock-r2.local/${objectKey}?part=${partNumber}`;
    },
    async completeMultipartUpload() {
      return { eTag: '"mock-etag"' };
    },
    async abortMultipartUpload() {},
    async presignGetObject(objectKey) {
      return `https://mock-r2.local/${objectKey}?sig=presigned`;
    },
    async getObjectText(objectKey) {
      if (objectKey.endsWith("master.m3u8")) {
        return "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2950000\n720p.m3u8\n";
      }
      return "#EXTM3U\n#EXTINF:4.0,\n720p_0000.ts\n#EXT-X-ENDLIST\n";
    },
    async getObjectToFile() {},
    async putObjectFromFile() {},
    async putObjectBuffer() {},
    async headObject() {
      return { contentLength: 10_000_000 };
    },
    async deleteObjects(keys) {
      deletedKeys.push(...keys);
    },
    async *listObjects() {},
    async ensureBucketCors() {},
  };
}

describe("apps/api Phase 3 integration tests (Upload Quota, HLS Rewriter, Visibility & Share Links)", () => {
  const dbHandle = createDb(DATABASE_URL);
  const redis = createRedisClient(REDIS_URL);
  let app: FastifyInstance;

  const workspaceId = generateId();
  const workspaceSlug = `p3-studio-${runTag}`;
  const clientId = generateId();
  const projectId = generateId();

  const ownerEmail = `p3-owner-${runTag}@example.com`;
  const reviewerEmail = `p3-reviewer-${runTag}@example.com`;
  const password = "StrongPassword123!";

  let ownerCookies = "";
  let reviewerCookies = "";

  const domainConfig: DomainConfig = {
    nodeEnv: "test",
    rootDomain: "localhost",
    appDomain: "localhost",
    apiDomain: "localhost",
    realtimeDomain: "localhost",
    appUrl: "http://localhost:3000",
    apiUrl: "http://localhost:4000",
  };

  const sendEmail: SendAuthEmailFn = async () => {};

  beforeAll(async () => {
    const workspaceCache = createWorkspaceSlugCache(dbHandle.db, redis);
    const auth = createAuth({
      db: dbHandle.db,
      redis: toAuthRedisAdapter(redis),
      secret: TEST_SECRET,
      baseURL: "http://localhost:4000",
      appURL: "http://localhost:3000",
      rootDomain: "localhost",
      appDomain: "localhost",
      realtimeDomain: "localhost",
      nodeEnv: "test",
      sendEmail,
      isActiveWorkspaceSlug: workspaceCache.isActive,
    });

    app = await buildApiServer({
      db: dbHandle.db,
      auth,
      domainConfig,
      sendEmail,
      redis,
      workspaceCache,
      rateLimitMax: 500,
      storage: createMockStorage(),
      cookieSecret: TEST_SECRET,
    });
    await app.ready();

    const inviterSeedId = generateId();
    await dbHandle.db.insert(users).values({
      id: inviterSeedId,
      name: "Seed Admin",
      email: `p3-seed-${runTag}@example.com`,
      emailVerified: true,
    });

    await dbHandle.db.insert(workspaces).values({
      id: workspaceId,
      name: `Phase 3 Studio ${runTag}`,
      slug: workspaceSlug,
      status: "active",
      planConfig: {
        tierName: "standard",
        storageQuotaBytes: 100_000_000, // 100 MB -> 110 MB burst cap
        burstPercent: 10,
        overageEnabled: false,
      },
    });

    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await dbHandle.db.insert(invitations).values([
      {
        id: generateId(),
        workspaceId,
        email: ownerEmail,
        role: "agency_owner",
        status: "pending",
        expiresAt,
        inviterId: inviterSeedId,
      },
      {
        id: generateId(),
        workspaceId,
        email: reviewerEmail,
        role: "client_reviewer",
        status: "pending",
        expiresAt,
        inviterId: inviterSeedId,
      },
    ]);

    await auth.api.signUpEmail({
      body: { email: ownerEmail, password, name: "Owner" },
    });
    await auth.api.signUpEmail({
      body: { email: reviewerEmail, password, name: "Client" },
    });

    const userRows = await dbHandle.db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(inArray(users.email, [ownerEmail, reviewerEmail]));
    const idByEmail = new Map(userRows.map((u) => [u.email, u.id]));

    await dbHandle.db.insert(clients).values({
      id: clientId,
      workspaceId,
      name: "Client Org",
    });

    await dbHandle.db.insert(workspaceMembers).values([
      {
        id: generateId(),
        workspaceId,
        userId: idByEmail.get(ownerEmail)!,
        role: "agency_owner",
        employmentType: "in_house",
      },
      {
        id: generateId(),
        workspaceId,
        userId: idByEmail.get(reviewerEmail)!,
        role: "client_reviewer",
        employmentType: "client_contact",
        clientId,
      },
    ]);

    await dbHandle.db.insert(projects).values({
      id: projectId,
      workspaceId,
      clientId,
      name: "Launch Commercial",
      status: "active",
    });

    const signIn = async (email: string) => {
      const res = await app.inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        headers: { origin: "http://localhost:3000" },
        payload: { email, password },
      });
      return extractCookies(res.headers["set-cookie"]);
    };

    ownerCookies = await signIn(ownerEmail);
    reviewerCookies = await signIn(reviewerEmail);
  });

  afterAll(async () => {
    const userRows = await dbHandle.db
      .select({ id: users.id })
      .from(users)
      .where(inArray(users.email, [ownerEmail, reviewerEmail, `p3-seed-${runTag}@example.com`]));
    const uids = userRows.map((u) => u.id);

    await dbHandle.db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    if (uids.length > 0) {
      await dbHandle.db.delete(sessions).where(inArray(sessions.userId, uids));
      await dbHandle.db.delete(users).where(inArray(users.id, uids));
    }
    await app.close();
    await redis.quit();
    await dbHandle.close();
  });

  it("enforces upload quota reservation, client visibility gating, HLS rewriting, and SHA-256 share links", async () => {
    const ownerHeaders = {
      cookie: ownerCookies,
      "x-workspace-slug": workspaceSlug,
    };

    // 1. Quota check rejects upload exceeding 110% burst cap (110 MB)
    const overQuotaRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/videos/upload/initiate",
      headers: ownerHeaders,
      payload: {
        projectId,
        title: "Too Big",
        fileName: "huge.mp4",
        fileSizeBytes: 120_000_000,
      },
    });
    expect(overQuotaRes.statusCode).toBe(413);

    // 2. Valid upload initiate + presign + complete
    const initRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/videos/upload/initiate",
      headers: ownerHeaders,
      payload: {
        projectId,
        title: "Hero Cut",
        fileName: "hero.mp4",
        fileSizeBytes: 10_000_000,
        isClientVisible: false,
      },
    });
    expect(initRes.statusCode).toBe(201);
    const initBody = initRes.json() as {
      reservationId: string;
      assetId: string;
      versionId: string;
    };

    const partsRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/videos/upload/${initBody.reservationId}/parts`,
      headers: ownerHeaders,
      payload: { partNumbers: [1] },
    });
    expect(partsRes.statusCode).toBe(200);

    const completeRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/videos/upload/${initBody.reservationId}/complete`,
      headers: ownerHeaders,
      payload: { parts: [{ partNumber: 1, eTag: '"etag-1"' }] },
    });
    expect(completeRes.statusCode).toBe(200);

    // 3. Internal comment vs client comment & client_reviewer isolation
    await app.inject({
      method: "POST",
      url: `/api/v1/workspace/videos/versions/${initBody.versionId}/comments`,
      headers: ownerHeaders,
      payload: {
        timestampMs: 1200,
        frameNumber: 28,
        body: "Internal editor note",
        visibility: "internal",
      },
    });

    // A client sees only the projects they are granted.
    const [reviewerMember] = await dbHandle.db
      .select({ id: workspaceMembers.id, clientId: workspaceMembers.clientId })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.role, "client_reviewer")));
    await dbHandle.db
      .insert(clientProjectAccess)
      .values({
        id: generateId(),
        workspaceId,
        clientId: reviewerMember!.clientId!,
        memberId: reviewerMember!.id,
        projectId,
      })
      .onConflictDoNothing();

    const reviewerBlocked = await app.inject({
      method: "GET",
      url: `/api/v1/workspace/videos/versions/${initBody.versionId}`,
      headers: { cookie: reviewerCookies, "x-workspace-slug": workspaceSlug },
    });
    expect(reviewerBlocked.statusCode).toBe(404);

    // Visibility changes only once a version is ready.
    await dbHandle.db.update(versions).set({ processingStatus: "ready" }).where(eq(versions.id, initBody.versionId));

    // Toggle client visibility ON
    const visRes = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspace/videos/versions/${initBody.versionId}/visibility`,
      headers: ownerHeaders,
      payload: { isClientVisible: true },
    });
    expect(visRes.statusCode).toBe(200);

    const reviewerAllowed = await app.inject({
      method: "GET",
      url: `/api/v1/workspace/videos/versions/${initBody.versionId}`,
      headers: { cookie: reviewerCookies, "x-workspace-slug": workspaceSlug },
    });
    expect(reviewerAllowed.statusCode).toBe(200);

    // Client portal returns client-visible video deliverables and strips internal data
    const portalRes = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/portal",
      headers: { cookie: reviewerCookies, "x-workspace-slug": workspaceSlug },
    });
    expect(portalRes.statusCode).toBe(200);
    const portalBody = portalRes.json() as {
      deliverables: Array<{ currentVersion: { id: string } | null }>;
    };
    expect(portalBody.deliverables.some((d) => d.currentVersion?.id === initBody.versionId)).toBe(true);

    // Another client's project video is hidden (404)
    const otherClientId = generateId();
    const otherProjId = generateId();
    await dbHandle.db.insert(clients).values({
      id: otherClientId,
      workspaceId,
      name: "Other Client Org",
    });
    await dbHandle.db.insert(projects).values({
      id: otherProjId,
      workspaceId,
      clientId: otherClientId,
      name: "Secret Other Project",
      status: "active",
    });
    const otherInitRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/videos/upload/initiate",
      headers: ownerHeaders,
      payload: {
        projectId: otherProjId,
        title: "Secret Client Video",
        fileName: "secret.mp4",
        fileSizeBytes: 1024,
        isClientVisible: true,
      },
    });
    expect(otherInitRes.statusCode).toBe(201);
    const otherInit = otherInitRes.json() as { versionId: string };
    const crossClientRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspace/videos/versions/${otherInit.versionId}`,
      headers: { cookie: reviewerCookies, "x-workspace-slug": workspaceSlug },
    });
    expect(crossClientRes.statusCode).toBe(404);
    expect(reviewerAllowed.statusCode).toBe(200);
    const detail = reviewerAllowed.json() as { comments: unknown[] };
    expect(detail.comments).toHaveLength(0); // internal note stays hidden!

    // 4. Share link stores SHA-256 tokenHash, enforces guest cookie, and supports review
    const shareCreateRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/share-links",
      headers: ownerHeaders,
      payload: {
        scope: "video",
        assetId: initBody.assetId,
        projectId,
        passcode: "4321",
        canComment: true,
        canApprove: true,
      },
    });
    expect(shareCreateRes.statusCode).toBe(201);
    const { token, shareLink } = shareCreateRes.json() as {
      token: string;
      shareLink: { id: string };
    };

    const [storedLink] = await dbHandle.db
      .select()
      .from(shareLinks)
      .where(eq(shareLinks.id, shareLink.id))
      .limit(1);
    expect(storedLink?.tokenHash).toBe(hashShareToken(token));
    expect(storedLink?.tokenHash).not.toBe(token);

    const guestEntryRes = await app.inject({
      method: "POST",
      url: `/api/v1/share/${token}/guest`,
      payload: {
        name: "Alex Client",
        email: "alex@client.com",
        passcode: "4321",
      },
    });
    expect(guestEntryRes.statusCode).toBe(200);
    const guestCookie = extractCookies(guestEntryRes.headers["set-cookie"]);

    const guestApproveRes = await app.inject({
      method: "POST",
      url: `/api/v1/share/${token}/versions/${initBody.versionId}/review`,
      headers: { cookie: guestCookie },
      payload: { decision: "approved", note: "Looks great" },
    });
    // The old decide endpoint is gone; guests decide through review requests (B6).
    expect(guestApproveRes.statusCode).toBe(404);

    // A guest writes to the client audience, under one identity per link and email,
    // and never receives the studio's internal comment or its drawings.
    const guestComment = (payload: Record<string, unknown>) =>
      app.inject({
        method: "POST",
        url: `/api/v1/share/${token}/versions/${initBody.versionId}/comments`,
        headers: { cookie: guestCookie },
        payload: { timestampMs: 1000, visibility: "internal", ...payload },
      });
    const first = await guestComment({ body: "Tighten the intro" });
    expect(first.statusCode).toBe(201);
    const { comment } = first.json() as { comment: { id: string } };
    const reply = await guestComment({ body: "And the outro", parentId: comment.id });
    expect(reply.statusCode).toBe(201);
    expect(reply.json()).toMatchObject({ comment: { parentId: comment.id, author: { kind: "guest" } } });
    const written = await dbHandle.db
      .select({ audience: comments.audience })
      .from(comments)
      .where(eq(comments.versionId, initBody.versionId));
    expect(written.filter((row) => row.audience === "client")).toHaveLength(2);

    const guestView = await app.inject({
      method: "GET",
      url: `/api/v1/share/${token}`,
      headers: { cookie: guestCookie },
    });
    expect(guestView.statusCode).toBe(200);
    const seen = (guestView.json() as { comments: Array<{ plainText: string; author: { name: string } }> })
      .comments;
    expect(seen.map((c) => c.plainText).sort()).toEqual(["And the outro", "Tighten the intro"]);
    expect(new Set(seen.map((c) => c.author.name)).size).toBe(1);

    // RBAC: client_reviewer cannot upload or delete assets; agency_owner can delete
    const reviewerHeaders = {
      cookie: reviewerCookies,
      "x-workspace-slug": workspaceSlug,
    };

    const reviewerUploadRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/videos/upload/initiate",
      headers: reviewerHeaders,
      payload: {
        projectId,
        title: "Unauthorized Upload",
        fileName: "unauth.mp4",
        fileSizeBytes: 1024,
        assetKind: "edit",
      },
    });
    expect(reviewerUploadRes.statusCode).toBe(403);

    const reviewerDeleteRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspace/videos/assets/${initBody.assetId}`,
      headers: reviewerHeaders,
    });
    expect(reviewerDeleteRes.statusCode).toBe(403);

    const ownerDeleteRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspace/videos/assets/${initBody.assetId}`,
      headers: ownerHeaders,
    });
    expect(ownerDeleteRes.statusCode).toBe(200);
    expect(ownerDeleteRes.json()).toEqual({
      deleted: true,
      assetId: initBody.assetId,
    });
  });

  it("enforces client_reviewer isolation on share links, internal comments/annotations, and hidden versions", async () => {
    const ownerHeaders = {
      cookie: ownerCookies,
      "x-workspace-slug": workspaceSlug,
    };
    const reviewerHeaders = {
      cookie: reviewerCookies,
      "x-workspace-slug": workspaceSlug,
    };

    // Create a video with v1 (client-visible) and v2 (hidden)
    const v1Init = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/videos/upload/initiate",
      headers: ownerHeaders,
      payload: {
        projectId,
        title: "Client Isolation Cut",
        fileName: "isolation-v1.mp4",
        fileSizeBytes: 2048,
        isClientVisible: true,
      },
    });
    expect(v1Init.statusCode).toBe(201);
    const v1 = v1Init.json() as {
      assetId: string;
      versionId: string;
      reservationId: string;
    };
    await app.inject({
      method: "POST",
      url: `/api/v1/workspace/videos/upload/${v1.reservationId}/complete`,
      headers: ownerHeaders,
      payload: { parts: [{ partNumber: 1, eTag: '"etag-v1"' }] },
    });

    const v2Init = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/videos/upload/initiate",
      headers: ownerHeaders,
      payload: {
        projectId,
        assetId: v1.assetId,
        title: "Client Isolation Cut",
        fileName: "isolation-v2.mp4",
        fileSizeBytes: 2048,
        isClientVisible: false,
      },
    });
    expect(v2Init.statusCode).toBe(201);
    const v2 = v2Init.json() as { versionId: string; reservationId: string };
    await app.inject({
      method: "POST",
      url: `/api/v1/workspace/videos/upload/${v2.reservationId}/complete`,
      headers: ownerHeaders,
      payload: { parts: [{ partNumber: 1, eTag: '"etag-v2"' }] },
    });

    // Post an internal comment WITH an Excalidraw annotation on v1
    const internalCommentRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/videos/versions/${v1.versionId}/comments`,
      headers: ownerHeaders,
      payload: {
        timestampMs: 500,
        frameNumber: 12,
        body: "Secret internal note",
        visibility: "internal",
        annotation: {
          aspectRatio: "16:9",
          elements: [{ id: "el-int", type: "rectangle", x: 0.1, y: 0.1 }],
        },
      },
    });
    expect(internalCommentRes.statusCode).toBe(201);

    // 1. client_reviewer cannot create or list share links
    const createShareRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/share-links",
      headers: reviewerHeaders,
      payload: { scope: "video", assetId: v1.assetId, projectId },
    });
    expect(createShareRes.statusCode).toBe(403);

    const listShareRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspace/share-links?projectId=${projectId}`,
      headers: reviewerHeaders,
    });
    expect(listShareRes.statusCode).toBe(403);

    // 2. client_reviewer cannot see internal comments, their annotations, or hidden v2 in switcher
    const detailRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspace/videos/versions/${v1.versionId}`,
      headers: reviewerHeaders,
    });
    expect(detailRes.statusCode).toBe(200);
    const detailBody = detailRes.json() as {
      versions: Array<{ id: string }>;
      comments: Array<{ plainText: string; annotations: unknown[] }>;
    };
    const internal = await dbHandle.db.select().from(comments).where(eq(comments.audience, "internal"));
    expect(internal.length).toBeGreaterThan(0);
    for (const note of internal) expect(detailRes.body).not.toContain(note.id);
    expect(detailBody.comments.flatMap((c) => c.annotations)).toEqual([]);
    expect(detailBody.versions.some((ver) => ver.id === v2.versionId)).toBe(
      false,
    );

    // 3. client_reviewer cannot post an internal comment (server forces visibility = "client")
    const clientCommentRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/videos/versions/${v1.versionId}/comments`,
      headers: reviewerHeaders,
      payload: {
        timestampMs: 900,
        frameNumber: 22,
        body: "Client comment attempt as internal",
        visibility: "internal",
      },
    });
    expect(clientCommentRes.statusCode).toBe(201);
    const posted = (clientCommentRes.json() as { comment: { id: string; author: { kind: string } } }).comment;
    expect(posted.author.kind).toBe("client");
    const [stored] = await dbHandle.db.select().from(comments).where(eq(comments.id, posted.id));
    expect(stored!.audience).toBe("client");

    // 4. client_reviewer cannot reach hidden v2 via detail/thumbnail, playlist, or download
    const v2DetailRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspace/videos/versions/${v2.versionId}`,
      headers: reviewerHeaders,
    });
    expect(v2DetailRes.statusCode).toBe(404);

    const v2PlaylistRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspace/videos/versions/${v2.versionId}/hls/master.m3u8`,
      headers: reviewerHeaders,
    });
    expect(v2PlaylistRes.statusCode).toBe(404);

    const v2DownloadRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspace/videos/versions/${v2.versionId}/download`,
      headers: reviewerHeaders,
    });
    expect(v2DownloadRes.statusCode).toBe(404);
  });

  it("keeps a video that the payout ledger points at, and its files", async () => {
    const headers = { cookie: ownerCookies, "x-workspace-slug": workspaceSlug };
    const upload = (extra: Record<string, unknown>) =>
      app.inject({
        method: "POST",
        url: "/api/v1/workspace/videos/upload/initiate",
        headers,
        payload: { projectId, title: "Paid Cut", fileName: "paid.mp4", fileSizeBytes: 2048, ...extra },
      });

    const reference = await upload({ assetKind: "reference" });
    expect(reference.statusCode).toBe(409);
    expect(reference.json()).toMatchObject({
      message: "project files return with the new upload flow in A7",
    });

    const init = await upload({});
    expect(init.statusCode).toBe(201);
    const { assetId, versionId } = init.json() as { assetId: string; versionId: string };

    const [owner] = await dbHandle.db
      .select({ id: users.id })
      .from(users)
      .where(inArray(users.email, [ownerEmail]));
    await dbHandle.db.insert(editorLedgerEntries).values({
      id: generateId(),
      workspaceId,
      editorUserId: owner!.id,
      projectId,
      deliverableId: assetId,
      entryType: "adjustment",
      amountCents: 500,
      note: "Revision fee",
    });

    deletedKeys.length = 0;
    for (const url of [
      `/api/v1/workspace/videos/assets/${assetId}`,
      // Its only version, so this would delete the deliverable too.
      `/api/v1/workspace/videos/versions/${versionId}`,
    ]) {
      const res = await app.inject({ method: "DELETE", url, headers });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ reason: "state" });
    }
    expect(deletedKeys).toEqual([]);

    // Deleting the project would take the video with it, so it is refused too.
    const projectDelete = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspace/projects/${projectId}`,
      headers,
    });
    expect(projectDelete.statusCode, projectDelete.body).toBe(409);
    expect(projectDelete.json()).toMatchObject({ code: "PROJECT_HAS_LEDGER_ENTRIES" });

    const detail = await app.inject({
      method: "GET",
      url: `/api/v1/workspace/videos/versions/${versionId}`,
      headers,
    });
    expect(detail.statusCode).toBe(200);
  });
});
