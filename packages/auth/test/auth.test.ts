import { createHmac } from "node:crypto";
import {
  createDb,
  eq,
  generateId,
  invitations,
  users,
  workspaces,
  type TenantContext,
  testDatabaseUrls,
} from "@repo/db/testing";
import type { AuthEmailPayload, WorkspaceRole } from "@repo/shared";
import { afterAll, describe, expect, it } from "vitest";
import {
  assertClientScope,
  AuthPolicyError,
  createAuth,
  createRedisClient,
  createRedisSecondaryStorage,
  getConfiguredAuthMethods,
  hasRole,
  requireActiveWritableWorkspace,
  requirePlatformAdmin,
  requireWorkspaceMember,
  resolveTrustedOrigins,
  rewriteAuthUrlToPlatformOrigin,
  type RedisClientLike,
} from "../src/index.js";

function decodeBase32(input: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const cleaned = input.toUpperCase().replace(/=+$/, "");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of cleaned) {
    const idx = alphabet.indexOf(char);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateTotpCode(totpUri: string, timestampMs = Date.now()): string {
  const secretParam = new URL(totpUri).searchParams.get("secret");
  if (!secretParam) {
    throw new Error(`Missing secret in TOTP URI: ${totpUri}`);
  }
  const key = decodeBase32(secretParam);
  const counter = Math.floor(timestampMs / 1000 / 30);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac("sha1", key).update(counterBuf).digest();
  const offset = (hmac[hmac.length - 1] ?? 0) & 0x0f;
  const binary =
    (((hmac[offset] ?? 0) & 0x7f) << 24) |
    (((hmac[offset + 1] ?? 0) & 0xff) << 16) |
    (((hmac[offset + 2] ?? 0) & 0xff) << 8) |
    ((hmac[offset + 3] ?? 0) & 0xff);
  return String(binary % 1_000_000).padStart(6, "0");
}

function mergeCookies(jar: Map<string, string>, res: Response): string {
  const setCookies =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : [];
  for (const raw of setCookies) {
    const firstPart = raw.split(";")[0] ?? "";
    const eqIdx = firstPart.indexOf("=");
    if (eqIdx > 0) {
      const name = firstPart.slice(0, eqIdx).trim();
      const val = firstPart.slice(eqIdx + 1).trim();
      if (val === "" || raw.toLowerCase().includes("max-age=0")) {
        jar.delete(name);
      } else {
        jar.set(name, val);
      }
    }
  }
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

function makeContext(overrides: Partial<TenantContext> = {}): TenantContext {
  return {
    workspaceId: "ws_1",
    workspaceSlug: "acme",
    workspaceStatus: "active",
    userId: "usr_1",
    role: "editor",
    isPlatformAdmin: false,
    clientId: null,
    allowedProjectIds: [],
    ...overrides,
  };
}

describe("@repo/auth RBAC and policy guards", () => {
  it("evaluates role checks; the platform admin flag grants no tenant role", () => {
    expect(hasRole(makeContext({ role: "editor" }), ["editor", "project_manager"])).toBe(
      true,
    );
    expect(hasRole(makeContext({ role: "scriptwriter" }), ["editor"])).toBe(false);
    expect(
      hasRole(makeContext({ role: "agency_owner", isPlatformAdmin: true }), [
        "platform_admin",
      ]),
    ).toBe(false);
  });

  it("enforces platform admin guard", () => {
    expect(() => requirePlatformAdmin(null)).toThrowError(AuthPolicyError);
    expect(() =>
      requirePlatformAdmin({ userId: "u1", isPlatformAdmin: false }),
    ).toThrowError(/Platform administrator privileges required/);
    expect(() =>
      requirePlatformAdmin({ userId: "u1", isPlatformAdmin: true }),
    ).not.toThrow();
  });

  it("enforces workspace membership and blocks read_only or suspended workspaces on mutations", () => {
    expect(() => requireWorkspaceMember(null)).toThrowError(AuthPolicyError);
    expect(() =>
      requireWorkspaceMember(makeContext({ workspaceStatus: "suspended" })),
    ).toThrowError(/suspended/);

    const readOnlyCtx = makeContext({ workspaceStatus: "read_only", role: "agency_owner" });
    expect(() => requireWorkspaceMember(readOnlyCtx, ["agency_owner"])).not.toThrow();
    expect(() =>
      requireActiveWritableWorkspace(readOnlyCtx, ["agency_owner"]),
    ).toThrowError(/read-only/);

    const activeCtx = makeContext({ workspaceStatus: "active", role: "agency_owner" });
    expect(() => requireActiveWritableWorkspace(activeCtx, ["agency_owner"])).not.toThrow();
  });

  it("enforces 6-role matrix across workspace permissions", () => {
    const roles: WorkspaceRole[] = [
      "platform_admin",
      "agency_owner",
      "project_manager",
      "editor",
      "scriptwriter",
      "client_reviewer",
    ];
    for (const role of roles) {
      const ctx = makeContext({
        role,
        isPlatformAdmin: role === "platform_admin",
      });
      if (role === "agency_owner" || role === "project_manager") {
        expect(() =>
          requireWorkspaceMember(ctx, ["agency_owner", "project_manager"]),
        ).not.toThrow();
      } else {
        expect(() =>
          requireWorkspaceMember(ctx, ["agency_owner", "project_manager"]),
        ).toThrowError(AuthPolicyError);
      }
    }
  });

  it("enforces client_reviewer clientId and project allowlist scope", () => {
    const missingBinding = makeContext({
      role: "client_reviewer",
      clientId: null,
    });
    expect(() => assertClientScope(missingBinding, { clientId: "c1" })).toThrowError(
      /missing a client binding/,
    );

    const scopedReviewer = makeContext({
      role: "client_reviewer",
      clientId: "client_a",
      allowedProjectIds: ["proj_1", "proj_2"],
    });
    expect(() =>
      assertClientScope(scopedReviewer, { clientId: "client_a", projectId: "proj_1" }),
    ).not.toThrow();
    expect(() =>
      assertClientScope(scopedReviewer, { clientId: "client_b", projectId: "proj_1" }),
    ).toThrowError(/Cross-client/);
    expect(() =>
      assertClientScope(scopedReviewer, { clientId: "client_a", projectId: "proj_9" }),
    ).toThrowError(/does not have access to this project/);

    // Internal roles are not constrained by client_reviewer allowlists
    const editorCtx = makeContext({ role: "editor" });
    expect(() =>
      assertClientScope(editorCtx, { clientId: "client_b", projectId: "proj_9" }),
    ).not.toThrow();
  });
});

describe("@repo/auth Redis secondaryStorage and dynamic trustedOrigins", () => {
  it("implements get, set, delete, getAndDelete, and increment with fixed TTL", async () => {
    const store = new Map<string, { value: string; ttl?: number }>();
    const fakeRedis: RedisClientLike = {
      get: async (key) => store.get(key)?.value ?? null,
      set: async (key, value, ...args) => {
        const ttl = args[0] === "EX" && typeof args[1] === "number" ? args[1] : undefined;
        store.set(key, { value, ttl });
        return "OK";
      },
      del: async (...keys) => {
        let deleted = 0;
        for (const k of keys) {
          if (store.delete(k)) deleted += 1;
        }
        return deleted;
      },
      incr: async (key) => {
        const curr = Number(store.get(key)?.value ?? "0") + 1;
        const prevTtl = store.get(key)?.ttl;
        store.set(key, { value: String(curr), ttl: prevTtl });
        return curr;
      },
      expire: async (key, seconds) => {
        const entry = store.get(key);
        if (!entry) return 0;
        entry.ttl = seconds;
        return 1;
      },
    };

    const storage = createRedisSecondaryStorage(fakeRedis, "test:");
    await storage.set("sess_1", "payload", 60);
    expect(await storage.get("sess_1")).toBe("payload");
    expect(await storage.getAndDelete("sess_1")).toBe("payload");
    expect(await storage.get("sess_1")).toBeNull();

    expect(await storage.increment("rl:1", 30)).toBe(1);
    expect(store.get("test:rl:1")?.ttl).toBe(30);
    expect(await storage.increment("rl:1", 99)).toBe(2);
    expect(store.get("test:rl:1")?.ttl).toBe(30);
  });

  it("dynamically trusts active workspace subdomain origins and rejects inactive/foreign origins", async () => {
    const deps = {
      baseURL: "https://api.studioops.io",
      appURL: "https://app.studioops.io",
      rootDomain: "studioops.io",
      appDomain: "app.studioops.io",
      isActiveWorkspaceSlug: async (slug: string) => slug === "acme",
    };

    const activeReq = new Request("https://api.studioops.io/api/auth/session", {
      headers: { origin: "https://acme.studioops.io" },
    });
    const activeOrigins = await resolveTrustedOrigins(activeReq, deps);
    expect(activeOrigins).toContain("https://acme.studioops.io");

    const inactiveReq = new Request("https://api.studioops.io/api/auth/session", {
      headers: { origin: "https://revoked.studioops.io" },
    });
    const inactiveOrigins = await resolveTrustedOrigins(inactiveReq, deps);
    expect(inactiveOrigins).not.toContain("https://revoked.studioops.io");

    const evilReq = new Request("https://api.studioops.io/api/auth/session", {
      headers: { origin: "https://evil.example.com" },
    });
    const evilOrigins = await resolveTrustedOrigins(evilReq, deps);
    expect(evilOrigins).not.toContain("https://evil.example.com");
  });

  it("disables crossSubDomainCookies unconditionally even for custom production rootDomain", async () => {
    const prodHandle = createDb(
      testDatabaseUrls().runtime,
    );
    try {
      const prodAuth = createAuth({
        db: prodHandle.db,
        secret: "test_secret_with_more_than_thirty_two_characters_123456",
        baseURL: "https://studioa.studioops.io",
        appURL: "https://app.studioops.io",
        rootDomain: "studioops.io",
        appDomain: "app.studioops.io",
        nodeEnv: "production",
      });
      const ctx = await prodAuth.$context;
      expect(ctx.options.advanced?.crossSubDomainCookies?.enabled).toBe(false);
      expect(ctx.authCookies.sessionToken.attributes.domain).toBeUndefined();
      expect(ctx.authCookies.sessionData.attributes.domain).toBeUndefined();
    } finally {
      await prodHandle.close();
    }
  });

  it("reports configured auth methods and conditional OAuth providers cleanly", () => {
    expect(
      getConfiguredAuthMethods({
        socialProviders: {
          google: { clientId: "", clientSecret: "" },
          github: { clientId: "gh_id", clientSecret: "" },
        },
      }),
    ).toEqual({
      emailPassword: true,
      magicLink: true,
      emailOtp: true,
      social: { google: false, github: false },
    });

    expect(
      getConfiguredAuthMethods({
        socialProviders: {
          google: { clientId: "g_id", clientSecret: "g_secret" },
          github: { clientId: "gh_id", clientSecret: "gh_secret" },
        },
      }),
    ).toEqual({
      emailPassword: true,
      magicLink: true,
      emailOtp: true,
      social: { google: true, github: true },
    });
  });

  it("social providers require a verified provider email (google and github)", async () => {
    const socialHandle = createDb(testDatabaseUrls().runtime);
    try {
      const social = createAuth({
        db: socialHandle.db,
        secret: "test_secret_with_more_than_thirty_two_characters_123456",
        baseURL: "http://localhost:4000",
        appURL: "http://localhost:3000",
        rootDomain: "localhost",
        nodeEnv: "test",
        socialProviders: {
          google: { clientId: "g_id", clientSecret: "g_secret" },
          github: { clientId: "gh_id", clientSecret: "gh_secret" },
        },
      });
      const ctx = await social.$context;
      const providers = ctx.options.socialProviders as Record<string, { requireEmailVerification?: boolean; clientId?: string }>;
      expect(providers.google?.clientId).toBe("g_id");
      expect(providers.google?.requireEmailVerification).toBe(true);
      expect(providers.github?.clientId).toBe("gh_id");
      expect(providers.github?.requireEmailVerification).toBe(true);
    } finally {
      await socialHandle.close();
    }
  });

  it("rewrites auth email URLs to trusted forwarded platform origin and blocks spoofed/inactive hosts", async () => {
    const deps = {
      baseURL: "http://localhost:4000",
      appURL: "http://localhost:3000",
      rootDomain: "localhost",
      isActiveWorkspaceSlug: async (slug: string) => slug === "vfy-m3c",
    };

    const rawMagicUrl =
      "http://localhost:4000/api/auth/magic-link/verify?token=abc&callbackURL=http%3A%2F%2Fvfy-m3c.localhost%3A3001%2F";
    const plainMagicUrl =
      "http://localhost:4000/api/auth/magic-link/verify?token=abc&callbackURL=%2F";

    const tenantReq = new Request("http://localhost:4000/api/auth/sign-in/magic-link", {
      headers: {
        "x-forwarded-host": "vfy-m3c.localhost:3001",
        "x-forwarded-proto": "http",
        origin: "http://vfy-m3c.localhost:3001",
      },
    });
    expect(await rewriteAuthUrlToPlatformOrigin(rawMagicUrl, tenantReq, deps)).toBe(
      "http://vfy-m3c.localhost:3001/api/auth/magic-link/verify?token=abc&callbackURL=http%3A%2F%2Fvfy-m3c.localhost%3A3001%2F",
    );

    const spoofedReq = new Request("http://localhost:4000/api/auth/sign-in/magic-link", {
      headers: {
        "x-forwarded-host": "evil.attacker.com",
        "x-forwarded-proto": "https",
      },
    });
    expect(await rewriteAuthUrlToPlatformOrigin(plainMagicUrl, spoofedReq, deps)).toBe(
      plainMagicUrl,
    );
    expect(await rewriteAuthUrlToPlatformOrigin(rawMagicUrl, spoofedReq, deps)).not.toContain(
      "evil.attacker.com",
    );

    const inactiveReq = new Request("http://localhost:4000/api/auth/sign-in/magic-link", {
      headers: {
        "x-forwarded-host": "suspended.localhost:3001",
        "x-forwarded-proto": "http",
      },
    });
    expect(await rewriteAuthUrlToPlatformOrigin(plainMagicUrl, inactiveReq, deps)).toBe(
      plainMagicUrl,
    );
  });
});

describe("@repo/auth Better Auth Drizzle schema & invite-only enforcement", () => {
  const databaseUrl =
    testDatabaseUrls().runtime;
  const handle = createDb(databaseUrl);
  const createdWorkspaceIds: string[] = [];
  const createdUserIds: string[] = [];
  const sentEmails: AuthEmailPayload[] = [];

  const auth = createAuth({
    db: handle.db,
    secret: "test_secret_with_more_than_thirty_two_characters_123456",
    baseURL: "http://localhost:4000",
    appURL: "http://localhost:3000",
    rootDomain: "localhost",
    sendEmail: async (payload) => {
      sentEmails.push(payload);
    },
  });

  afterAll(async () => {
    for (const workspaceId of createdWorkspaceIds) {
      await handle.db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    }
    for (const userId of createdUserIds) {
      await handle.db.delete(users).where(eq(users.id, userId));
    }
    await handle.close();
  });

  it("initializes Better Auth context and creates no account for an uninvited sign-up", async () => {
    const ctx = await auth.$context;
    expect(ctx.options.appName).toBe("StudioOps");

    const suffix = generateId().slice(0, 8);
    const uninvitedRes = await auth.handler(
      new Request("http://localhost:4000/api/auth/sign-up/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:3000",
        },
        body: JSON.stringify({
          name: "Stranger",
          email: `stranger-${suffix}@example.com`,
          password: "StrongPassword123!",
        }),
      }),
    );
    // Invite-only sign-up needs an invitation, in the library too (A9): the
    // same 403 the API's gate gives, and no account is created.
    expect(uninvitedRes.status).toBe(403);
    expect(await uninvitedRes.json()).toEqual({ code: "INVITE_REQUIRED", message: "Sign-up needs a valid invitation." });
    const created = await handle.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, `stranger-${suffix}@example.com`));
    expect(created).toHaveLength(0);
  });

  it("allows sign-up when a valid pending workspace invitation exists and triggers verification email callback", async () => {
    const suffix = generateId().slice(0, 8);
    const inviterId = generateId();
    const workspaceId = generateId();
    const invitedEmail = `invited-${suffix}@example.com`;
    createdUserIds.push(inviterId);
    createdWorkspaceIds.push(workspaceId);

    await handle.db.insert(users).values({
      id: inviterId,
      name: "Agency Owner",
      email: `owner-${suffix}@example.com`,
      emailVerified: true,
    });

    await handle.db.insert(workspaces).values({
      id: workspaceId,
      name: "Invite Studio",
      slug: `invite-studio-${suffix}`,
      status: "active",
    });

    const invitationId = generateId();

    await handle.db.insert(invitations).values({
      id: invitationId,
      workspaceId,
      email: invitedEmail,
      role: "editor",
      status: "pending",
      expiresAt: new Date(Date.now() + 3_600_000),
      inviterId,
      employmentType: "in_house",
    });

    const signupRes = await auth.handler(
      new Request("http://localhost:4000/api/auth/sign-up/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:3000",
        },
        body: JSON.stringify({
          name: "Invited Editor",
          email: invitedEmail,
          password: "StrongPassword123!",
          invitationId,
        }),
      }),
    );

    expect(signupRes.status).toBe(200);
    const body = (await signupRes.json()) as { user: { id: string; email: string } };
    expect(body.user.email).toBe(invitedEmail);
    createdUserIds.push(body.user.id);
    expect(sentEmails.some((e) => e.type === "verification" && e.to === invitedEmail)).toBe(
      true,
    );
  });

  it("enables 2FA TOTP, triggers twoFactorRedirect on sign-in, and verifies TOTP and single-use backup codes", async () => {
    const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";
    const redis = createRedisClient(redisUrl);
    const authWithRedis = createAuth({
      db: handle.db,
      redis,
      secret: "test_secret_with_more_than_thirty_two_characters_123456",
      baseURL: "http://localhost:4000",
      appURL: "http://localhost:3000",
      rootDomain: "localhost",
      sendEmail: async (payload) => {
        sentEmails.push(payload);
      },
    });

    try {
      const suffix = generateId().slice(0, 8);
      const inviterId = generateId();
      const workspaceId = generateId();
      const email = `twofa-${suffix}@example.com`;
      const password = "TwoFactorPass123!";
      createdUserIds.push(inviterId);
      createdWorkspaceIds.push(workspaceId);

      await handle.db.insert(users).values({
        id: inviterId,
        name: "Owner",
        email: `owner-2fa-${suffix}@example.com`,
        emailVerified: true,
      });

      await handle.db.insert(workspaces).values({
        id: workspaceId,
        name: "2FA Studio",
        slug: `twofa-studio-${suffix}`,
        status: "active",
      });

      const invitationId = generateId();

      await handle.db.insert(invitations).values({
        id: invitationId,
        workspaceId,
        email,
        role: "agency_owner",
        status: "pending",
        expiresAt: new Date(Date.now() + 3_600_000),
        inviterId,
        employmentType: "in_house",
      });

      const jar = new Map<string, string>();
      const signupRes = await authWithRedis.handler(
        new Request("http://localhost:4000/api/auth/sign-up/email", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "http://localhost:3000",
          },
          body: JSON.stringify({ name: "2FA User", email, password, invitationId }),
        }),
      );
      expect(signupRes.status).toBe(200);
      const signupData = (await signupRes.json()) as { user: { id: string } };
      createdUserIds.push(signupData.user.id);
      mergeCookies(jar, signupRes);
      // Sign-in needs a verified address (A9).
      const unverifiedSignIn = await authWithRedis.handler(
        new Request("http://localhost:4000/api/auth/sign-in/email", {
          method: "POST",
          headers: { "content-type": "application/json", origin: "http://localhost:3000" },
          body: JSON.stringify({ email, password }),
        }),
      );
      expect(unverifiedSignIn.status).toBe(403);
      expect(await unverifiedSignIn.json()).toEqual({ code: "EMAIL_NOT_VERIFIED", message: "Email not verified" });
      await handle.db.update(users).set({ emailVerified: true }).where(eq(users.id, signupData.user.id));
      // Invite-only sign-up opens no session; sign in for one.
      const firstSignIn = await authWithRedis.handler(
        new Request("http://localhost:4000/api/auth/sign-in/email", {
          method: "POST",
          headers: { "content-type": "application/json", origin: "http://localhost:3000" },
          body: JSON.stringify({ email, password }),
        }),
      );
      expect(firstSignIn.status).toBe(200);
      let cookieHeader = mergeCookies(jar, firstSignIn);
      expect(cookieHeader).toContain("session_token=");

      // 1. Enable 2FA (returns TOTP URI + 10 backup codes)
      const enableRes = await authWithRedis.handler(
        new Request("http://localhost:4000/api/auth/two-factor/enable", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "http://localhost:3000",
            cookie: cookieHeader,
          },
          body: JSON.stringify({ password }),
        }),
      );
      expect(enableRes.status).toBe(200);
      const enableData = (await enableRes.json()) as {
        totpURI: string;
        backupCodes: string[];
      };
      expect(enableData.totpURI).toMatch(/^otpauth:\/\/totp\//);
      expect(enableData.backupCodes).toHaveLength(10);

      // 2. Verify initial TOTP code to activate twoFactorEnabled = true
      const totpCode = generateTotpCode(enableData.totpURI);
      const activateRes = await authWithRedis.handler(
        new Request("http://localhost:4000/api/auth/two-factor/verify-totp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "http://localhost:3000",
            cookie: cookieHeader,
          },
          body: JSON.stringify({ code: totpCode }),
        }),
      );
      expect(activateRes.status).toBe(200);

      // 3. Sign in fresh -> must return twoFactorRedirect: true
      const totpJar = new Map<string, string>();
      const signInRes1 = await authWithRedis.handler(
        new Request("http://localhost:4000/api/auth/sign-in/email", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "http://localhost:3000",
          },
          body: JSON.stringify({ email, password }),
        }),
      );
      expect(signInRes1.status).toBe(200);
      const signInData1 = (await signInRes1.json()) as { twoFactorRedirect?: boolean };
      expect(signInData1.twoFactorRedirect).toBe(true);
      cookieHeader = mergeCookies(totpJar, signInRes1);

      // 4. Complete 2FA challenge with TOTP
      const verifyChallengeRes = await authWithRedis.handler(
        new Request("http://localhost:4000/api/auth/two-factor/verify-totp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "http://localhost:3000",
            cookie: cookieHeader,
          },
          body: JSON.stringify({ code: generateTotpCode(enableData.totpURI) }),
        }),
      );
      expect(verifyChallengeRes.status).toBe(200);
      const authedCookie = mergeCookies(totpJar, verifyChallengeRes);
      expect(authedCookie).toContain("session_token=");

      // 5. Sign in fresh again -> complete 2FA challenge with a single-use backup code
      const backupJar = new Map<string, string>();
      const signInRes2 = await authWithRedis.handler(
        new Request("http://localhost:4000/api/auth/sign-in/email", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "http://localhost:3000",
          },
          body: JSON.stringify({ email, password }),
        }),
      );
      expect(signInRes2.status).toBe(200);
      const backupChallengeCookie = mergeCookies(backupJar, signInRes2);
      const backupCode = enableData.backupCodes[0]!;

      const verifyBackupRes = await authWithRedis.handler(
        new Request("http://localhost:4000/api/auth/two-factor/verify-backup-code", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "http://localhost:3000",
            cookie: backupChallengeCookie,
          },
          body: JSON.stringify({ code: backupCode }),
        }),
      );
      expect(verifyBackupRes.status).toBe(200);

      // 6. Verify backup code cannot be reused on a subsequent sign-in
      const reuseJar = new Map<string, string>();
      const signInRes3 = await authWithRedis.handler(
        new Request("http://localhost:4000/api/auth/sign-in/email", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "http://localhost:3000",
          },
          body: JSON.stringify({ email, password }),
        }),
      );
      const reuseCookie = mergeCookies(reuseJar, signInRes3);
      const reuseRes = await authWithRedis.handler(
        new Request("http://localhost:4000/api/auth/two-factor/verify-backup-code", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "http://localhost:3000",
            cookie: reuseCookie,
          },
          body: JSON.stringify({ code: backupCode }),
        }),
      );
      expect(reuseRes.status).toBeGreaterThanOrEqual(400);
    } finally {
      await redis.quit();
    }
  });

  it("issues host-only Set-Cookie (no Domain=) on custom domains and honors rememberMe=false vs rememberMe=true", async () => {
    const suffix = generateId().slice(0, 8);
    const inviterId = generateId();
    const workspaceId = generateId();
    const email = `remember-${suffix}@example.com`;
    const password = "RememberMePass123!";
    createdUserIds.push(inviterId);
    createdWorkspaceIds.push(workspaceId);

    await handle.db.insert(users).values({
      id: inviterId,
      name: "Owner",
      email: `owner-rem-${suffix}@example.com`,
      emailVerified: true,
    });

    await handle.db.insert(workspaces).values({
      id: workspaceId,
      name: "Studio A",
      slug: `studio-a-${suffix}`,
      status: "active",
    });

    const invitationId = generateId();

    await handle.db.insert(invitations).values({
      id: invitationId,
      workspaceId,
      email,
      role: "agency_owner",
      status: "pending",
      expiresAt: new Date(Date.now() + 3_600_000),
      inviterId,
      employmentType: "in_house",
    });

    const prodAuth = createAuth({
      db: handle.db,
      secret: "test_secret_with_more_than_thirty_two_characters_123456",
      baseURL: `https://studio-a-${suffix}.studioops.io`,
      appURL: "https://app.studioops.io",
      rootDomain: "studioops.io",
      appDomain: "app.studioops.io",
      nodeEnv: "production",
      sendEmail: async (payload) => {
        sentEmails.push(payload);
      },
    });

    const signupRes = await prodAuth.handler(
      new Request(`https://studio-a-${suffix}.studioops.io/api/auth/sign-up/email`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: `https://studio-a-${suffix}.studioops.io`,
        },
        body: JSON.stringify({ name: "Isolated User", email, password, invitationId }),
      }),
    );
    expect(signupRes.status).toBe(200);
    const signupBody = (await signupRes.json()) as { user: { id: string } };
    createdUserIds.push(signupBody.user.id);
    // Sign-in needs a verified address (A9); this test is about cookies.
    await handle.db.update(users).set({ emailVerified: true }).where(eq(users.id, signupBody.user.id));

    // 1. rememberMe: false -> session-only cookie (no Max-Age / Expires) and NO Domain=
    const sessionOnlyRes = await prodAuth.handler(
      new Request(`https://studio-a-${suffix}.studioops.io/api/auth/sign-in/email`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: `https://studio-a-${suffix}.studioops.io`,
        },
        body: JSON.stringify({ email, password, rememberMe: false }),
      }),
    );
    expect(sessionOnlyRes.status).toBe(200);
    const sessionOnlyCookies = sessionOnlyRes.headers.getSetCookie();
    const sessionTokenCookieFalse = sessionOnlyCookies.find((c) =>
      c.includes("session_token="),
    );
    expect(sessionTokenCookieFalse).toBeDefined();
    expect(sessionTokenCookieFalse).not.toMatch(/;\s*Domain=/i);
    expect(sessionTokenCookieFalse).not.toMatch(/;\s*Max-Age=/i);
    expect(sessionTokenCookieFalse).not.toMatch(/;\s*Expires=/i);

    // 2. rememberMe: true -> persistent 7-day cookie (Max-Age=604800) and NO Domain=
    const persistentRes = await prodAuth.handler(
      new Request(`https://studio-a-${suffix}.studioops.io/api/auth/sign-in/email`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: `https://studio-a-${suffix}.studioops.io`,
        },
        body: JSON.stringify({ email, password, rememberMe: true }),
      }),
    );
    expect(persistentRes.status).toBe(200);
    const persistentCookies = persistentRes.headers.getSetCookie();
    const sessionTokenCookieTrue = persistentCookies.find((c) =>
      c.includes("session_token="),
    );
    expect(sessionTokenCookieTrue).toBeDefined();
    expect(sessionTokenCookieTrue).not.toMatch(/;\s*Domain=/i);
    expect(sessionTokenCookieTrue).toMatch(/Max-Age=604800/i);
  });

  it("supports magicLink + emailOTP for existing invited users, blocks unknown users, and sets host-only last_used_login_method cookie", async () => {
    const suffix = generateId().slice(0, 8);
    const inviterId = generateId();
    const workspaceId = generateId();
    const email = `passwordless-${suffix}@example.com`;
    const password = "Passwordless123!";
    createdUserIds.push(inviterId);
    createdWorkspaceIds.push(workspaceId);

    await handle.db.insert(users).values({
      id: inviterId,
      name: "Owner",
      email: `owner-pwl-${suffix}@example.com`,
      emailVerified: true,
    });

    await handle.db.insert(workspaces).values({
      id: workspaceId,
      name: "Passwordless Studio",
      slug: `pwl-studio-${suffix}`,
      status: "active",
    });

    const invitationId = generateId();

    await handle.db.insert(invitations).values({
      id: invitationId,
      workspaceId,
      email,
      role: "editor",
      status: "pending",
      expiresAt: new Date(Date.now() + 3_600_000),
      inviterId,
      employmentType: "in_house",
    });

    const signupRes = await auth.handler(
      new Request("http://localhost:4000/api/auth/sign-up/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:3000",
        },
        body: JSON.stringify({ name: "Editor", email, password, invitationId }),
      }),
    );
    expect(signupRes.status).toBe(200);
    const signupBody = (await signupRes.json()) as { user: { id: string } };
    createdUserIds.push(signupBody.user.id);

    // 1. Magic link for existing invited user via forwarded studio proxy origin rewrites URL to studio host
    const studioOrigin = `http://pwl-studio-${suffix}.localhost:3001`;
    const magicReq = await auth.handler(
      new Request("http://localhost:4000/api/auth/sign-in/magic-link", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: studioOrigin,
          "x-forwarded-host": `pwl-studio-${suffix}.localhost:3001`,
          "x-forwarded-proto": "http",
        },
        body: JSON.stringify({
          email,
          callbackURL: `${studioOrigin}/`,
        }),
      }),
    );
    expect(magicReq.status).toBe(200);
    const magicEmail = [...sentEmails]
      .reverse()
      .find((e) => e.type === "magic_link" && e.to === email);
    expect(magicEmail?.url).toBeDefined();
    expect(new URL(magicEmail!.url!).origin).toBe(studioOrigin);

    // Unknown user magic link should NOT send magic_link email (disableSignUp: true)
    const unknownEmail = `unknown-${suffix}@example.com`;
    await auth.handler(
      new Request("http://localhost:4000/api/auth/sign-in/magic-link", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:3000",
        },
        body: JSON.stringify({
          email: unknownEmail,
          callbackURL: "http://localhost:3000/",
        }),
      }),
    );
    expect(
      sentEmails.some((e) => e.type === "magic_link" && e.to === unknownEmail),
    ).toBe(false);

    // Verify magic link token
    const magicVerifyRes = await auth.handler(
      new Request(magicEmail!.url!, {
        method: "GET",
        headers: { origin: "http://localhost:3000" },
      }),
    );
    expect([200, 302]).toContain(magicVerifyRes.status);
    const magicCookies = magicVerifyRes.headers.getSetCookie();
    const magicLastLoginCookie = magicCookies.find((c) =>
      c.includes("last_used_login_method="),
    );
    expect(magicLastLoginCookie).toContain("magic-link");
    expect(magicLastLoginCookie).not.toMatch(/;\s*Domain=/i);

    // 2. Email OTP sign-in triggers sendEmail(type: "email_otp") and signs in + sets last_used_login_method=email-otp
    // Unknown user emailOTP should NOT send email_otp email (disableSignUp: true)
    await auth.handler(
      new Request("http://localhost:4000/api/auth/email-otp/send-verification-otp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:3000",
        },
        body: JSON.stringify({ email: unknownEmail, type: "sign-in" }),
      }),
    );
    expect(
      sentEmails.some((e) => e.type === "email_otp" && e.to === unknownEmail),
    ).toBe(false);

    const otpReq = await auth.handler(
      new Request("http://localhost:4000/api/auth/email-otp/send-verification-otp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:3000",
        },
        body: JSON.stringify({ email, type: "sign-in" }),
      }),
    );
    expect(otpReq.status).toBe(200);
    const otpEmail = [...sentEmails]
      .reverse()
      .find((e) => e.type === "email_otp" && e.to === email);
    expect(otpEmail?.otp).toMatch(/^\d{6}$/);

    const otpSignInRes = await auth.handler(
      new Request("http://localhost:4000/api/auth/sign-in/email-otp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:3000",
        },
        body: JSON.stringify({ email, otp: otpEmail!.otp! }),
      }),
    );
    expect(otpSignInRes.status).toBe(200);
    const otpCookies = otpSignInRes.headers.getSetCookie();
    const otpLastLoginCookie = otpCookies.find((c) =>
      c.includes("last_used_login_method="),
    );
    expect(otpLastLoginCookie).toContain("email-otp");
    expect(otpLastLoginCookie).not.toMatch(/;\s*Domain=/i);
  });
});
