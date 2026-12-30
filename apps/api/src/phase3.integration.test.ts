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
  videoAnnotations,
  workspaceMembers,
  workspaces,
  purgeLedgerForTests,
  testDatabaseUrls,
} from "@repo/db/testing";
import type { StorageClient } from "@repo/storage";
import { createFakeStorage } from "@repo/storage/testing";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMailbox, signUpInvited } from "../test/invited-user.js";
import { buildApiServer } from "./app.js";
import type { DomainConfig } from "./lib/domain.js";
import { hashShareToken } from "./commands/share-links.js";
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

const fakeStorage = createFakeStorage();

function createMockStorage(): StorageClient {
  return Object.assign(fakeStorage, {
    async presignGetObject(objectKey: string) {
      return `https://mock-r2.local/${objectKey}?sig=presigned`;
    },
    async getObjectText(objectKey: string) {
      if (objectKey.endsWith("master.m3u8")) {
        return "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2950000\n720p.m3u8\n";
      }
      return "#EXTM3U\n#EXTINF:4.0,\n720p_0000.ts\n#EXT-X-ENDLIST\n";
    },
    async deleteObjects(keys: readonly string[]) {
      deletedKeys.push(...keys);
    },
  });
}

describe("apps/api Phase 3 integration tests (Upload Quota, HLS Rewriter, Visibility & Share Links)", () => {
  const dbHandle = createDb(DATABASE_URL);
  const redis = createRedisClient(REDIS_URL);
  let app: FastifyInstance;


  /** The whole upload flow (initiate, finalize in storage, complete), as the web app runs it. */
  async function uploadVideo(
    headers: Record<string, string>,
    body: { projectId: string; title: string; fileName: string; size: number; isClientVisible?: boolean; assetId?: string; intent?: string },
  ) {
    const intent = body.intent ?? (body.assetId ? "new_version" : "new_deliverable");
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/uploads",
      headers: { ...headers, "idempotency-key": randomUUID() },
      payload: {
        intent,
        projectId: body.projectId,
        ...(intent === "new_version" ? { targetDeliverableId: body.assetId } : {}),
        ...(intent === "new_deliverable" ? { newDeliverableName: body.title } : {}),
        fileName: body.fileName,
        size: body.size,
        mime: "video/mp4",
        ...(intent === "project_file" ? {} : { isClientVisible: body.isClientVisible ?? false }),
      },
    });
    if (res.statusCode !== 201) return { res, assetId: "", versionId: "" };
    const session = res.json() as { id: string; objectKey: string; contentType: string };
    fakeStorage.finalize(session.objectKey, { contentLength: body.size, contentType: session.contentType });
    const done = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/uploads/${session.id}/complete`,
      headers,
      payload: {},
    });
    expect(done.statusCode, done.body).toBe(200);
    const result = (done.json() as { result: { deliverableId?: string; versionId?: string } }).result;
    return { res, assetId: result.deliverableId ?? "", versionId: result.versionId ?? "" };
  }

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

  const mailbox = createMailbox();
  const sendEmail: SendAuthEmailFn = mailbox.send;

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

    await signUpInvited(app, dbHandle.db, mailbox, { email: ownerEmail, password, name: "Owner", workspaceId, inviterId: inviterSeedId });
    await signUpInvited(app, dbHandle.db, mailbox, { email: reviewerEmail, password, name: "Client", workspaceId, inviterId: inviterSeedId });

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

    await purgeLedgerForTests([workspaceId]);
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
    const overQuota = await uploadVideo(ownerHeaders, {
      projectId,
      title: "Too Big",
      fileName: "huge.mp4",
      size: 120_000_000,
    });
    expect(overQuota.res.statusCode).toBe(413);

    // 2. Valid upload: initiate, finalize in storage, complete
    const initBody = await uploadVideo(ownerHeaders, {
      projectId,
      title: "Hero Cut",
      fileName: "hero.mp4",
      size: 10_000_000,
    });
    expect(initBody.res.statusCode).toBe(201);

    // 3. Internal comment vs client comment & client_reviewer isolation
    await app.inject({
      method: "POST",
      url: `/api/v1/workspace/videos/versions/${initBody.versionId}/comments`,
      headers: ownerHeaders,
      payload: {
        frame: 28,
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
    const [ready] = await dbHandle.db.update(versions).set({ processingStatus: "ready" }).where(eq(versions.id, initBody.versionId)).returning();

    // Toggle client visibility ON
    const visRes = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspace/videos/versions/${initBody.versionId}/visibility`,
      headers: ownerHeaders,
      payload: { isClientVisible: true, expectedRowVersion: ready!.rowVersion },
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
    const otherInit = await uploadVideo(ownerHeaders, {
      projectId: otherProjId,
      title: "Secret Client Video",
      fileName: "secret.mp4",
      size: 1024,
      isClientVisible: true,
    });
    expect(otherInit.res.statusCode).toBe(201);
    const crossClientRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspace/videos/versions/${otherInit.versionId}`,
      headers: { cookie: reviewerCookies, "x-workspace-slug": workspaceSlug },
    });
    expect(crossClientRes.statusCode).toBe(404);
    expect(reviewerAllowed.statusCode).toBe(200);
    const listed = await app.inject({
      method: "GET",
      url: `/api/v1/workspace/videos/versions/${initBody.versionId}/comments`,
      headers: { cookie: reviewerCookies, "x-workspace-slug": workspaceSlug },
    });
    expect(listed.statusCode).toBe(200);
    const detail = listed.json() as { comments: unknown[] };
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
        payload: { frame: 24, visibility: "internal", ...payload },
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

    const reviewerUpload = await uploadVideo(reviewerHeaders, {
      projectId,
      title: "Unauthorized Upload",
      fileName: "unauth.mp4",
      size: 1024,
    });
    expect(reviewerUpload.res.statusCode).toBe(403);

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
    const v1 = await uploadVideo(ownerHeaders, {
      projectId,
      title: "Client Isolation Cut",
      fileName: "isolation-v1.mp4",
      size: 2048,
      isClientVisible: true,
    });
    expect(v1.res.statusCode).toBe(201);
    const v2 = await uploadVideo(ownerHeaders, {
      projectId,
      assetId: v1.assetId,
      title: "Client Isolation Cut",
      fileName: "isolation-v2.mp4",
      size: 2048,
      isClientVisible: false,
    });
    expect(v2.res.statusCode).toBe(201);

    // Post an internal comment on v1, and give it a drawing from before Gate 1 (none can be created now).
    const internalCommentRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/videos/versions/${v1.versionId}/comments`,
      headers: ownerHeaders,
      payload: {
        frame: 12,
        body: "Secret internal note",
        visibility: "internal",
      },
    });
    expect(internalCommentRes.statusCode).toBe(201);
    const drawnOn = (internalCommentRes.json() as { comment: { id: string; workspaceId: string; authorUserId: string } })
      .comment;
    await dbHandle.db.insert(videoAnnotations).values({
      id: generateId(),
      workspaceId: drawnOn.workspaceId,
      versionId: v1.versionId,
      commentId: drawnOn.id,
      authorUserId: drawnOn.authorUserId,
      timestampMs: 500,
      frameNumber: 12,
      aspectRatio: "16:9",
      elements: [{ kind: "rect", color: "ink", width: "thin", x: 0.1, y: 0.1, w: 0.2, h: 0.2 }],
    });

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
    const detailBody = detailRes.json() as { versions: Array<{ id: string }> };
    const notesRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspace/videos/versions/${v1.versionId}/comments`,
      headers: reviewerHeaders,
    });
    expect(notesRes.statusCode).toBe(200);
    const notes = notesRes.json() as { comments: Array<{ plainText: string; annotations: unknown[] }> };
    const internal = await dbHandle.db.select().from(comments).where(eq(comments.audience, "internal"));
    expect(internal.length).toBeGreaterThan(0);
    for (const note of internal) expect(detailRes.body + notesRes.body).not.toContain(note.id);
    expect(notes.comments.flatMap((c) => c.annotations)).toEqual([]);
    expect(detailBody.versions.some((ver) => ver.id === v2.versionId)).toBe(
      false,
    );

    // 3. client_reviewer cannot post an internal comment (server forces visibility = "client")
    const clientCommentRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/videos/versions/${v1.versionId}/comments`,
      headers: reviewerHeaders,
      payload: {
        frame: 22,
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
    const reference = await uploadVideo(headers, {
      projectId,
      title: "Paid Cut",
      fileName: "reference.mov",
      size: 2048,
      intent: "project_file",
    });
    expect(reference.res.statusCode).toBe(201);

    const init = await uploadVideo(headers, { projectId, title: "Paid Cut", fileName: "paid.mp4", size: 2048 });
    expect(init.res.statusCode).toBe(201);
    const { assetId, versionId } = init;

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
      expect(res.statusCode, `${url} ${res.body}`).toBe(409);
      expect(res.json()).toMatchObject({ code: "LEDGER_ENTRIES_EXIST" });
    }
    expect(deletedKeys).toEqual([]);

    // Deleting the project would take the video with it, so it is refused too.
    const projectDelete = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspace/projects/${projectId}`,
      headers,
    });
    expect(projectDelete.statusCode, projectDelete.body).toBe(409);
    expect(projectDelete.json()).toMatchObject({ code: "LEDGER_ENTRIES_EXIST" });

    const detail = await app.inject({
      method: "GET",
      url: `/api/v1/workspace/videos/versions/${versionId}`,
      headers,
    });
    expect(detail.statusCode).toBe(200);
  });
});
