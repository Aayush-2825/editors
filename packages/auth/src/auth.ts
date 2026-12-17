import {
  and,
  betterAuthDrizzleSchema,
  clientProjectAccess,
  createRepository,
  eq,
  generateId,
  invitations,
  isNull,
  isWorkspaceSlugActive,
  users,
  workspaceMembers,
  writeAuditLog,
  type Database,
} from "@repo/db";
import { createGlobalRepo } from "@repo/db/global";
import { findPendingInvitationByEmail } from "@repo/db/lookups";
import {
  buildControlPlaneOrigin,
  isLocalhostHost,
  isTrustedWorkspaceOrigin,
  parseTenantHost,
  type AuthEmailPayload,
  type AuthMethodsSummary,
} from "@repo/shared";
import { createHmac, timingSafeEqual } from "node:crypto";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { lastLoginMethod } from "better-auth/plugins";
import { emailOTP } from "better-auth/plugins/email-otp";
import { magicLink } from "better-auth/plugins/magic-link";
import { organization } from "better-auth/plugins/organization";
import { twoFactor } from "better-auth/plugins/two-factor";
import {
  workspaceAc,
  workspaceOrganizationRoles,
} from "./organization-access.js";
import {
  createRedisSecondaryStorage,
  type RedisClientLike,
} from "./redis-storage.js";

/** One answer for every refused sign-up, so it reveals nothing about the address (A9). */
export const INVITE_REQUIRED_MESSAGE = "Sign-up needs a valid invitation.";

/**
 * Proof that this browser created the account: set on the sign-up response,
 * checked when the emailed verification link is opened. Sign-up does not sign
 * in when sign-up is invite-only (the response is the same for an address that
 * already has an account), so the session can no longer carry that proof.
 */
export const SIGN_UP_PROOF_COOKIE = "cs_signup_proof";
const SIGN_UP_PROOF_MAX_AGE = 60 * 60 * 24 * 7;

function signUpProofMac(secret: string, userId: string): string {
  return createHmac("sha256", secret).update(`signup-proof:${userId}`).digest("base64url");
}

export function signUpProofValue(secret: string, userId: string): string {
  return `${userId}.${signUpProofMac(secret, userId)}`;
}

/** True when the request carries a valid sign-up proof for `userId`. */
export function hasSignUpProof(secret: string, userId: string, cookieHeader: string | null): boolean {
  if (!cookieHeader) return false;
  for (const part of cookieHeader.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name !== SIGN_UP_PROOF_COOKIE) continue;
    const value = decodeURIComponent(rest.join("="));
    const dot = value.lastIndexOf(".");
    if (dot <= 0 || value.slice(0, dot) !== userId) continue;
    const given = Buffer.from(value.slice(dot + 1));
    const expected = Buffer.from(signUpProofMac(secret, userId));
    if (given.length === expected.length && timingSafeEqual(given, expected)) return true;
  }
  return false;
}

/**
 * A display name: 1 to 100 characters once trimmed, with no control or
 * invisible format characters, no angle brackets and no link. Names appear in
 * teammates' screens and in emails sent to other people.
 */
export function isAcceptableDisplayName(name: unknown): boolean {
  if (typeof name !== "string") return false;
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > 100) return false;
  if (/[\p{Cc}\p{Cf}<>]/u.test(trimmed)) return false;
  return !/:\/\/|\bwww\./i.test(trimmed);
}

export type SendAuthEmailFn = (payload: AuthEmailPayload) => Promise<void>;

export interface SocialProviderCredentials {
  clientId: string;
  clientSecret: string;
}

export interface AuthSocialProvidersConfig {
  google?: Partial<SocialProviderCredentials> | undefined;
  github?: Partial<SocialProviderCredentials> | undefined;
}

export interface CreateAuthOptions {
  db: Database;
  redis?: RedisClientLike;
  secret: string;
  baseURL: string;
  appURL: string;
  rootDomain: string;
  appDomain?: string;
  realtimeDomain?: string;
  appName?: string;
  nodeEnv?: string;
  sendEmail?: SendAuthEmailFn;
  isActiveWorkspaceSlug?: (slug: string) => Promise<boolean>;
  allowPublicSignUp?: boolean;
  requireEmailVerification?: boolean;
  socialProviders?: AuthSocialProvidersConfig;
  /**
   * Optional extra static trusted origins (e.g., localhost test ports).
   */
  additionalTrustedOrigins?: string[];
}

function readProviderCredentials(
  explicit: Partial<SocialProviderCredentials> | undefined,
  envClientIdKey: string,
  envClientSecretKey: string,
): SocialProviderCredentials | undefined {
  const clientId = (explicit?.clientId ?? process.env[envClientIdKey] ?? "").trim();
  const clientSecret = (
    explicit?.clientSecret ??
    process.env[envClientSecretKey] ??
    ""
  ).trim();
  if (!clientId || !clientSecret) {
    return undefined;
  }
  return { clientId, clientSecret };
}

export function resolveConfiguredSocialProviders(
  config?: AuthSocialProvidersConfig,
): {
  google?: SocialProviderCredentials;
  github?: SocialProviderCredentials;
} {
  const google = readProviderCredentials(
    config?.google,
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
  );
  const github = readProviderCredentials(
    config?.github,
    "GITHUB_CLIENT_ID",
    "GITHUB_CLIENT_SECRET",
  );
  return {
    ...(google ? { google } : {}),
    ...(github ? { github } : {}),
  };
}

export function getConfiguredAuthMethods(
  options?: Pick<CreateAuthOptions, "socialProviders">,
): AuthMethodsSummary {
  const social = resolveConfiguredSocialProviders(options?.socialProviders);
  return {
    emailPassword: true,
    magicLink: true,
    emailOtp: true,
    social: {
      google: Boolean(social.google),
      github: Boolean(social.github),
    },
  };
}

export interface TrustedOriginResolverDeps {
  appURL: string;
  baseURL: string;
  rootDomain: string;
  appDomain?: string;
  realtimeDomain?: string;
  additionalTrustedOrigins?: string[];
  isActiveWorkspaceSlug: (slug: string) => Promise<boolean>;
}

function extractForwardedOrigin(request?: Request): string | null {
  if (!request) return null;
  const rawForwardedHost = request.headers.get("x-forwarded-host");
  if (!rawForwardedHost) return null;
  const forwardedHost = rawForwardedHost.split(",")[0]?.trim();
  if (!forwardedHost) return null;
  const rawProto = request.headers.get("x-forwarded-proto");
  const proto =
    rawProto?.split(",")[0]?.trim().toLowerCase() ||
    (isLocalhostHost(forwardedHost) ? "http" : "https");
  if (proto !== "http" && proto !== "https") return null;
  return `${proto}://${forwardedHost}`;
}

function extractRequestOriginCandidate(request?: Request): string | null {
  if (!request) return null;
  const originHeader = request.headers.get("origin");
  if (originHeader) return originHeader;

  const forwardedOrigin = extractForwardedOrigin(request);
  if (forwardedOrigin) return forwardedOrigin;

  const host = request.headers.get("host");
  if (!host) return null;

  const proto = isLocalhostHost(host) ? "http" : "https";
  return `${proto}://${host}`;
}

async function isAllowedPlatformOrigin(
  candidateOrigin: string,
  deps: TrustedOriginResolverDeps,
): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(candidateOrigin);
  } catch {
    return false;
  }

  if (parsed.origin === new URL(deps.appURL).origin) {
    return true;
  }
  if (
    deps.additionalTrustedOrigins?.some((allowed) => {
      try {
        return new URL(allowed).origin === parsed.origin;
      } catch {
        return false;
      }
    })
  ) {
    return true;
  }

  const originCheckOpts = {
    rootDomain: deps.rootDomain,
    appDomain: deps.appDomain,
    realtimeDomain: deps.realtimeDomain,
  };
  if (!isTrustedWorkspaceOrigin(parsed.origin, originCheckOpts)) {
    return false;
  }

  const hostInfo = parseTenantHost(parsed.host, originCheckOpts);
  if (hostInfo.kind === "tenant" && hostInfo.slug) {
    return deps.isActiveWorkspaceSlug(hostInfo.slug);
  }
  return (
    hostInfo.kind === "control_plane" ||
    hostInfo.kind === "api" ||
    hostInfo.kind === "realtime"
  );
}

export async function rewriteAuthUrlToPlatformOrigin(
  rawUrl: string,
  request: Request | undefined,
  deps: TrustedOriginResolverDeps,
): Promise<string> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return rawUrl;
  }

  const baseOrigin = (() => {
    try {
      return new URL(deps.baseURL).origin;
    } catch {
      return deps.baseURL;
    }
  })();

  const candidates: string[] = [];
  const forwardedOrigin = extractForwardedOrigin(request);
  if (forwardedOrigin) candidates.push(forwardedOrigin);

  const originHeader = request?.headers.get("origin");
  if (originHeader) candidates.push(originHeader);

  const callbackParam = parsedUrl.searchParams.get("callbackURL");
  if (callbackParam && /^https?:\/\//i.test(callbackParam)) {
    try {
      candidates.push(new URL(callbackParam).origin);
    } catch {
      // ignore invalid callbackURL
    }
  }

  const refererHeader = request?.headers.get("referer");
  if (refererHeader) {
    try {
      candidates.push(new URL(refererHeader).origin);
    } catch {
      // ignore invalid referer
    }
  }

  for (const candidate of candidates) {
    let candidateUrl: URL;
    try {
      candidateUrl = new URL(candidate);
    } catch {
      continue;
    }
    if (candidateUrl.origin === baseOrigin) {
      continue;
    }
    if (await isAllowedPlatformOrigin(candidateUrl.origin, deps)) {
      const rewritten = new URL(parsedUrl.toString());
      rewritten.protocol = candidateUrl.protocol;
      rewritten.host = candidateUrl.host;
      return rewritten.toString();
    }
  }

  return rawUrl;
}

export async function resolveTrustedOrigins(
  request: Request | undefined,
  deps: TrustedOriginResolverDeps,
): Promise<string[]> {
  const origins = new Set<string>([
    deps.baseURL,
    deps.appURL,
    buildControlPlaneOrigin({
      rootDomain: deps.rootDomain,
      appDomain: deps.appDomain,
    }),
    ...(deps.additionalTrustedOrigins ?? []),
  ]);

  const candidate = extractRequestOriginCandidate(request);
  if (!candidate) {
    return Array.from(origins);
  }

  let parsedOrigin: string;
  let parsedHost: string;
  try {
    const url = new URL(candidate);
    parsedOrigin = url.origin;
    parsedHost = url.host;
  } catch {
    return Array.from(origins);
  }

  const hostInfo = parseTenantHost(parsedHost, {
    rootDomain: deps.rootDomain,
    appDomain: deps.appDomain,
    realtimeDomain: deps.realtimeDomain,
  });

  if (hostInfo.kind === "tenant" && hostInfo.slug) {
    const active = await deps.isActiveWorkspaceSlug(hostInfo.slug);
    if (
      active &&
      isTrustedWorkspaceOrigin(parsedOrigin, {
        rootDomain: deps.rootDomain,
        appDomain: deps.appDomain,
        realtimeDomain: deps.realtimeDomain,
      })
    ) {
      origins.add(parsedOrigin);
    }
  } else if (
    isTrustedWorkspaceOrigin(parsedOrigin, {
      rootDomain: deps.rootDomain,
      appDomain: deps.appDomain,
      realtimeDomain: deps.realtimeDomain,
    })
  ) {
    origins.add(parsedOrigin);
  }

  return Array.from(origins);
}

const defaultSendEmail: SendAuthEmailFn = async (payload) => {
  // Injected transport should always be supplied in production/worker setups.
  if (process.env.NODE_ENV !== "test") {
    console.warn(
      `[@repo/auth] No sendEmail handler configured; dropped ${payload.type} email to ${payload.to}`,
    );
  }
};

function getHeaderFromContext(
  ctx: { request?: Request; headers?: Headers } | null | undefined,
  name: string,
): string | null {
  return ctx?.headers?.get(name) ?? ctx?.request?.headers.get(name) ?? null;
}

interface VerificationContext {
  revokeUnprovenAccess: (userId: string, request: Request | undefined) => Promise<void>;
}

/**
 * Better Auth endpoints our own routes replace (§5.6). They write and read the
 * same tables without `authorize`, workspace status or our audit rows, so they
 * answer 404 over HTTP. `delete` has no route of ours: nothing may call it.
 * `accept-invitation` is replaced too: ours also refuses a read-only or
 * suspended workspace. `leave` and `reject-invitation` change membership with no
 * audit row, epoch bump or socket eviction. `list`, `set-active` and
 * `list-user-invitations` return workspace billing fields and invitation
 * internals to any member. The web app calls none of these. Sign-in and sign-out
 * flows stay.
 */
export const DISABLED_AUTH_PATHS = [
  "/organization/create",
  "/organization/update",
  "/organization/delete",
  "/organization/invite-member",
  "/organization/accept-invitation",
  "/organization/cancel-invitation",
  "/organization/get-invitation",
  "/organization/list-invitations",
  "/organization/update-member-role",
  "/organization/remove-member",
  "/organization/list-members",
  "/organization/get-full-organization",
  "/organization/get-organization",
  "/organization/get-active-member",
  "/organization/get-active-member-role",
  "/organization/leave",
  "/organization/reject-invitation",
  "/organization/list",
  "/organization/set-active",
  "/organization/list-user-invitations",
] as const;

export function createAuth(options: CreateAuthOptions) {
  const {
    db,
    redis,
    secret,
    baseURL,
    appURL,
    rootDomain,
    appDomain,
    realtimeDomain,
    appName = "StudioOps",
    nodeEnv = process.env.NODE_ENV ?? "development",
    sendEmail = defaultSendEmail,
    allowPublicSignUp = false,
    requireEmailVerification = false,
    additionalTrustedOrigins = [],
  } = options;
  const globalRepo = createGlobalRepo(db);

  const isProd = nodeEnv === "production";
  const useSecureCookies = isProd || !isLocalhostHost(rootDomain);
  const activeSlugChecker =
    options.isActiveWorkspaceSlug ??
    (async (slug: string) => isWorkspaceSlugActive(db, slug));

  const trustedOriginDeps: TrustedOriginResolverDeps = {
    appURL,
    baseURL,
    rootDomain,
    appDomain,
    realtimeDomain,
    additionalTrustedOrigins,
    isActiveWorkspaceSlug: activeSlugChecker,
  };

  const secondaryStorage = redis
    ? createRedisSecondaryStorage(redis, "ba:")
    : undefined;

  const configuredSocialProviders = resolveConfiguredSocialProviders(
    options.socialProviders,
  );
  const hasSocialProviders = Boolean(
    configuredSocialProviders.google || configuredSocialProviders.github,
  );

  // The verification hook below needs the finished instance; TypeScript cannot
  // infer `auth` from options that refer back to it.
  const verification: { context?: VerificationContext } = {};

  const auth = betterAuth({
    appName,
    baseURL,
    secret,
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: betterAuthDrizzleSchema,
    }),
    ...(secondaryStorage ? { secondaryStorage } : {}),
    ...(hasSocialProviders ? { socialProviders: configuredSocialProviders } : {}),
    disabledPaths: [...DISABLED_AUTH_PATHS],
    user: {
      modelName: "users",
      additionalFields: {
        isPlatformAdmin: {
          type: "boolean",
          required: false,
          defaultValue: false,
          input: false,
        },
        deletedAt: {
          type: "date",
          required: false,
          input: false,
        },
      },
      validateUserInfo: async ({ user, source }) => {
        if (source.action !== "create-user" || allowPublicSignUp) {
          return;
        }
        // Programmatic server-side user provisioning (admin / bootstrap) is permitted.
        if (source.method === "admin") {
          return;
        }
        // Backstop behind the API's sign-up gate; also covers social sign-up,
        // where the provider has proven the address.
        const email = typeof user.email === "string" ? user.email.trim().toLowerCase() : "";
        if (!email || !(await findPendingInvitationByEmail(db, email))) {
          return { error: "INVITE_REQUIRED", errorDescription: INVITE_REQUIRED_MESSAGE };
        }
      },
      // Keep off. A verified account could move itself to an invited address: the
      // mailbox owner's click then marks that address verified on that account,
      // and `beforeEmailVerification` does not run for a change of email.
      changeEmail: {
        enabled: false,
      },
      deleteUser: {
        enabled: false,
      },
    },
    session: {
      modelName: "sessions",
      storeSessionInDatabase: true,
      expiresIn: 60 * 60 * 24 * 7, // 7 days
      updateAge: 60 * 60 * 24, // 24 hours
      freshAge: 60 * 60, // 1 hour
      cookieCache: {
        enabled: true,
        maxAge: 60 * 5,
        strategy: "compact",
        // A cookie cached while the account was unverified stops being trusted
        // once it is verified, so sessions removed at that point die at once.
        version: async (_session, user) => {
          if (user.emailVerified) return "1";
          const [row] = await globalRepo
            .select({ emailVerified: users.emailVerified })
            .from(users)
            .where(eq(users.id, user.id))
            .limit(1);
          return row?.emailVerified ? "2" : "1";
        },
      },
    },
    account: {
      modelName: "accounts",
      encryptOAuthTokens: true,
    },
    verification: {
      modelName: "verifications",
    },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 12,
      maxPasswordLength: 256,
      revokeSessionsOnPasswordReset: true,
      requireEmailVerification,
      // Invite-only: no session from sign-up, so an address that already has an
      // account gets the same 200 as a new one (Better Auth's generic duplicate
      // response). The verification link signs the new user in.
      autoSignIn: allowPublicSignUp,
      sendResetPassword: async ({ user, url, token }, request) => {
        const rewrittenUrl = await rewriteAuthUrlToPlatformOrigin(
          url,
          request,
          trustedOriginDeps,
        );
        await sendEmail({
          type: "password_reset",
          to: user.email,
          subject: `Reset your ${appName} password`,
          url: rewrittenUrl,
          token,
          recipientName: user.name,
        });
      },
      onPasswordReset: async ({ user }, request) => {
        await writeAuditLog(db, {
          actorUserId: user.id,
          action: "auth.password_reset",
          targetType: "user",
          targetId: user.id,
          ipAddress: request?.headers.get("x-forwarded-for") ?? null,
          userAgent: request?.headers.get("user-agent") ?? null,
        });
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: false,
      autoSignInAfterVerification: true,
      // Anyone holding a forwarded invitation link can create the account for
      // the invited address. If the mailbox owner verifies it from a browser
      // that neither created it (sign-up proof cookie) nor is signed in to it,
      // whoever created it loses the password and sessions.
      beforeEmailVerification: async (user, request) => {
        await verification.context!.revokeUnprovenAccess(user.id, request);
      },
      sendVerificationEmail: async ({ user, url, token }, request) => {
        const rewrittenUrl = await rewriteAuthUrlToPlatformOrigin(
          url,
          request,
          trustedOriginDeps,
        );
        await sendEmail({
          type: "verification",
          to: user.email,
          subject: `Verify your ${appName} email address`,
          url: rewrittenUrl,
          token,
          recipientName: user.name,
        });
      },
      afterEmailVerification: async (user, request) => {
        await writeAuditLog(db, {
          actorUserId: user.id,
          action: "auth.email_verified",
          targetType: "user",
          targetId: user.id,
          ipAddress: request?.headers.get("x-forwarded-for") ?? null,
          userAgent: request?.headers.get("user-agent") ?? null,
        });
      },
    },
    // Library errors (social callback, bad links) land in the app, whose root
    // page sends link errors to /auth/link-expired and the rest to /sign-in.
    onAPIError: {
      errorURL: `${appURL.replace(/\/+$/, "")}/`,
    },
    hooks: {
      // Account fields a user may set themselves (A9). `/update-user` keeps the
      // name only: an avatar URL would load from any host in teammates'
      // browsers, and the web app has no avatar upload, so a non-null `image`
      // is refused. Email and the flags are never input (library and
      // `input: false`).
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/update-user" && ctx.path !== "/sign-up/email") return;
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        if (body.image !== undefined && body.image !== null) {
          throw new APIError("BAD_REQUEST", { code: "IMAGE_NOT_ALLOWED", message: "Profile images cannot be set." });
        }
        if ((ctx.path === "/sign-up/email" || body.name !== undefined) && !isAcceptableDisplayName(body.name)) {
          throw new APIError("BAD_REQUEST", {
            code: "INVALID_NAME",
            message: "Use a name of 1 to 100 characters without links or special characters.",
          });
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/sign-up/email") return;
        const returned = ctx.context.returned as { user?: { id?: unknown } } | undefined;
        const userId = returned && !(returned instanceof Error) ? returned.user?.id : undefined;
        if (typeof userId !== "string") return;
        // Set for the synthetic user of a duplicate too, so both answers match;
        // that id belongs to no account, so the proof is worthless there.
        ctx.setCookie(SIGN_UP_PROOF_COOKIE, signUpProofValue(secret, userId), {
          httpOnly: true,
          sameSite: "lax",
          secure: useSecureCookies,
          path: "/",
          maxAge: SIGN_UP_PROOF_MAX_AGE,
        });
      }),
    },
    trustedOrigins: async (request) =>
      resolveTrustedOrigins(request, trustedOriginDeps),
    // Off: the API's limiter (apps/api `auth-rate-limit.ts`) covers every auth
    // path, per IP and per email, with one 429 shape (A9).
    rateLimit: {
      enabled: false,
    },
    advanced: {
      useSecureCookies,
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
      },
      // Strict per-platform isolation: session cookies are always host-only (no Domain=)
      // so control plane, studioA, and studioB each maintain isolated sessions.
      crossSubDomainCookies: {
        enabled: false,
      },
      ipAddress: {
        ipAddressHeaders: ["x-forwarded-for", "x-real-ip"],
        ipv6Subnet: 64,
      },
      database: {
        generateId: () => generateId(),
      },
    },
    plugins: [
      organization({
        allowUserToCreateOrganization: false,
        creatorRole: "agency_owner",
        invitationExpiresIn: 60 * 60 * 24 * 7,
        cancelPendingInvitationsOnReInvite: true,
        ac: workspaceAc,
        roles: workspaceOrganizationRoles,
        sendInvitationEmail: async (data) => {
          let inviteOrigin = appURL.replace(/\/+$/, "");
          try {
            const parsed = new URL(appURL);
            const portPart = parsed.port ? `:${parsed.port}` : "";
            const cleanRoot = rootDomain.trim().toLowerCase().split(":")[0] || "localhost";
            inviteOrigin = `${parsed.protocol}//${data.organization.slug}.${cleanRoot}${portPart}`;
          } catch {
            // keep fallback appURL
          }
          const inviteUrl = `${inviteOrigin}/accept-invite?id=${encodeURIComponent(data.id)}`;
          await sendEmail({
            type: "workspace_invitation",
            to: data.email,
            subject: `You are invited to join ${data.organization.name} on ${appName}`,
            url: inviteUrl,
            invitationId: data.id,
            workspaceId: data.organization.id,
            workspaceName: data.organization.name,
            workspaceSlug: data.organization.slug,
            inviterName: data.inviter.user.name,
            role: data.role,
          });
        },
        schema: {
          organization: {
            modelName: "workspaces",
            additionalFields: {
              status: {
                type: "string",
                required: false,
                defaultValue: "active",
                input: false,
              },
              setupFeeStatus: {
                type: "string",
                required: false,
                defaultValue: "pending",
                input: false,
              },
              payoutsEnabled: {
                type: "boolean",
                required: false,
                defaultValue: false,
                input: false,
              },
            },
          },
          member: {
            modelName: "workspace_members",
            fields: {
              organizationId: "workspaceId",
            },
            additionalFields: {
              employmentType: {
                type: "string",
                required: false,
                defaultValue: "in_house",
                input: false,
              },
              clientId: {
                type: "string",
                required: false,
                input: false,
              },
            },
          },
          invitation: {
            modelName: "invitations",
            fields: {
              organizationId: "workspaceId",
            },
            additionalFields: {
              employmentType: {
                type: "string",
                required: false,
                defaultValue: "in_house",
                input: false,
              },
              clientId: {
                type: "string",
                required: false,
                input: false,
              },
              projectIds: {
                type: "string[]",
                required: false,
                input: false,
              },
            },
          },
        },
        organizationHooks: {
          afterCreateInvitation: async ({ invitation, inviter, organization: org }) => {
            await writeAuditLog(db, {
              workspaceId: org.id,
              actorUserId: inviter.id,
              action: "member.invited",
              targetType: "invitation",
              targetId: invitation.id,
              metadata: {
                email: invitation.email,
                role: invitation.role,
              },
            });
          },
          afterAcceptInvitation: async ({
            invitation,
            member,
            user,
            organization: org,
          }) => {
            const repo = createRepository(db).systemScope(org.id, "accept invitation");
            const [invRow] = await repo
              .select({
                employmentType: invitations.employmentType,
                clientId: invitations.clientId,
                projectIds: invitations.projectIds,
              })
              .from(invitations)
              .where(eq(invitations.id, invitation.id))
              .limit(1);

            if (invRow) {
              await repo
                .update(workspaceMembers)
                .set({
                  employmentType: invRow.employmentType,
                  clientId: invRow.clientId,
                })
                .where(eq(workspaceMembers.id, member.id));

              if (
                invRow.clientId &&
                Array.isArray(invRow.projectIds) &&
                invRow.projectIds.length > 0
              ) {
                for (const projectId of invRow.projectIds) {
                  await repo
                    .insert(clientProjectAccess)
                    .values({
                      id: generateId(),
                      workspaceId: org.id,
                      clientId: invRow.clientId,
                      memberId: member.id,
                      projectId,
                    })
                    .onConflictDoNothing();
                }
              }
            }

            await writeAuditLog(db, {
              workspaceId: org.id,
              actorUserId: user.id,
              action: "member.invitation_accepted",
              targetType: "member",
              targetId: member.id,
              metadata: {
                invitationId: invitation.id,
                role: member.role,
              },
            });
          },
          afterCancelInvitation: async ({ invitation, cancelledBy, organization: org }) => {
            await writeAuditLog(db, {
              workspaceId: org.id,
              actorUserId: cancelledBy.id,
              action: "member.invitation_canceled",
              targetType: "invitation",
              targetId: invitation.id,
              metadata: {
                email: invitation.email,
              },
            });
          },
          afterUpdateMemberRole: async ({
            member,
            previousRole,
            user,
            organization: org,
          }) => {
            await writeAuditLog(db, {
              workspaceId: org.id,
              actorUserId: user.id,
              action: "member.role_updated",
              targetType: "member",
              targetId: member.id,
              metadata: {
                previousRole,
                nextRole: member.role,
              },
            });
          },
          afterRemoveMember: async ({ member, user, organization: org }) => {
            await writeAuditLog(db, {
              workspaceId: org.id,
              actorUserId: user.id,
              action: "member.removed",
              targetType: "member",
              targetId: member.id,
              metadata: {
                removedUserId: member.userId,
              },
            });
          },
        },
      }),
      twoFactor({
        issuer: appName,
        schema: {
          twoFactor: {
            modelName: "two_factor",
          },
        },
        totpOptions: {
          digits: 6,
          period: 30,
        },
        backupCodeOptions: {
          amount: 10,
          length: 10,
          storeBackupCodes: "encrypted",
        },
        otpOptions: {
          sendOTP: async ({ user, otp }) => {
            await sendEmail({
              type: "two_factor_otp",
              to: user.email,
              subject: `Your ${appName} two-factor verification code`,
              otp,
              recipientName: user.name,
            });
          },
          period: 5,
          digits: 6,
          allowedAttempts: 5,
          storeOTP: "encrypted",
        },
      }),
      lastLoginMethod({
        storeInDatabase: false,
      }),
      magicLink({
        disableSignUp: true,
        sendMagicLink: async ({ email, url, token }, ctx) => {
          const normalized = email.trim().toLowerCase();
          if (!allowPublicSignUp) {
            const [existingUser] = await globalRepo
              .select({ id: users.id })
              .from(users)
              .where(and(eq(users.email, normalized), isNull(users.deletedAt)))
              .limit(1);
            if (!existingUser) {
              return;
            }
          }
          const rewrittenUrl = await rewriteAuthUrlToPlatformOrigin(
            url,
            ctx?.request,
            trustedOriginDeps,
          );
          await sendEmail({
            type: "magic_link",
            to: normalized,
            subject: `Sign in to ${appName}`,
            url: rewrittenUrl,
            token,
          });
        },
      }),
      emailOTP({
        disableSignUp: true,
        storeOTP: "encrypted",
        sendVerificationOTP: async ({ email, otp, type }) => {
          const normalized = email.trim().toLowerCase();
          if (!allowPublicSignUp) {
            const [existingUser] = await globalRepo
              .select({ id: users.id })
              .from(users)
              .where(and(eq(users.email, normalized), isNull(users.deletedAt)))
              .limit(1);
            if (!existingUser) {
              return;
            }
          }
          const subject =
            type === "sign-in"
              ? `Your ${appName} sign-in code`
              : type === "forget-password"
                ? `Your ${appName} password reset code`
                : `Your ${appName} verification code`;
          await sendEmail({
            type: "email_otp",
            to: normalized,
            subject,
            otp,
          });
        },
      }),
    ],
    databaseHooks: {
      session: {
        create: {
          after: async (sessionRecord, ctx) => {
            await writeAuditLog(db, {
              workspaceId:
                typeof sessionRecord.activeOrganizationId === "string"
                  ? sessionRecord.activeOrganizationId
                  : null,
              actorUserId: sessionRecord.userId,
              action: "auth.session.created",
              targetType: "session",
              targetId: sessionRecord.id,
              ipAddress:
                sessionRecord.ipAddress ??
                getHeaderFromContext(ctx, "x-forwarded-for") ??
                null,
              userAgent:
                sessionRecord.userAgent ??
                getHeaderFromContext(ctx, "user-agent") ??
                null,
            });
          },
        },
        delete: {
          before: async (sessionRecord, ctx) => {
            await writeAuditLog(db, {
              workspaceId:
                typeof sessionRecord.activeOrganizationId === "string"
                  ? sessionRecord.activeOrganizationId
                  : null,
              actorUserId: sessionRecord.userId,
              action: "auth.session.revoked",
              targetType: "session",
              targetId: sessionRecord.id,
              ipAddress: getHeaderFromContext(ctx, "x-forwarded-for"),
              userAgent: getHeaderFromContext(ctx, "user-agent"),
            });
          },
        },
      },
      user: {
        update: {
          after: async (userRecord, ctx) => {
            await writeAuditLog(db, {
              actorUserId: userRecord.id,
              action: "user.updated",
              targetType: "user",
              targetId: userRecord.id,
              ipAddress: getHeaderFromContext(ctx, "x-forwarded-for"),
              userAgent: getHeaderFromContext(ctx, "user-agent"),
              metadata: {
                email: userRecord.email,
                emailVerified: userRecord.emailVerified,
              },
            });
          },
        },
      },
      account: {
        create: {
          after: async (accountRecord, ctx) => {
            await writeAuditLog(db, {
              actorUserId: accountRecord.userId,
              action: "account.linked",
              targetType: "account",
              targetId: accountRecord.id,
              ipAddress: getHeaderFromContext(ctx, "x-forwarded-for"),
              userAgent: getHeaderFromContext(ctx, "user-agent"),
              metadata: {
                providerId: accountRecord.providerId,
              },
            });
          },
        },
      },
    },
  });

  verification.context = {
    async revokeUnprovenAccess(userId, request) {
      if (request && hasSignUpProof(secret, userId, request.headers.get("cookie"))) return;
      const current = request
        ? await auth.api.getSession({
            headers: request.headers,
            query: { disableCookieCache: true },
          })
        : null;
      if (current?.user.id === userId) return;

      const { internalAdapter } = await auth.$context;
      for (const account of await internalAdapter.findAccounts(userId)) {
        await internalAdapter.deleteAccount(account.id);
      }
      await internalAdapter.deleteUserSessions(userId);
    },
  };

  return auth;
}

export type AppAuth = ReturnType<typeof createAuth>;
