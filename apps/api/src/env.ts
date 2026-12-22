import { loadShareTokens } from "@repo/commands";

export interface ApiEnv {
  nodeEnv: string;
  host: string;
  port: number;
  databaseUrl: string;
  redisUrl: string;
  rootDomain: string;
  appDomain: string;
  apiDomain: string;
  realtimeDomain: string;
  appUrl: string;
  apiUrl: string;
  emailFrom: string;
  betterAuthSecret: string;
  betterAuthUrl: string;
  googleClientId?: string;
  googleClientSecret?: string;
  githubClientId?: string;
  githubClientSecret?: string;
  rateLimitMax: number;
  rateLimitWindowMs: number;
  /** The A9 auth limiter; on unless `AUTH_RATE_LIMIT=off` (refused in production). */
  authRateLimit: boolean;
  /** Fastify `trustProxy`: the proxy hops whose X-Forwarded-For is believed. */
  trustProxy: string;
  s3Endpoint: string;
  s3Region: string;
  s3Bucket: string;
  s3AccessKeyId: string;
  s3SecretAccessKey: string;
}

export function validateApiEnv(source: NodeJS.ProcessEnv = process.env): void {
  const required = [
    "DATABASE_URL",
    "REDIS_URL",
    "ROOT_DOMAIN",
    "APP_URL",
    "API_URL",
    "BETTER_AUTH_SECRET",
    "EMAIL_FROM",
    "S3_ENDPOINT",
    "S3_REGION",
    "S3_BUCKET",
    "S3_ACCESS_KEY_ID",
    "S3_SECRET_ACCESS_KEY",
  ] as const;
  const missing = required.filter((key) => !source[key]?.trim());
  if (missing.length > 0) {
    throw new Error(
      `API startup configuration is incomplete. Missing required environment variables: ${missing.join(", ")}. Load the repository .env file (pnpm dev does this automatically).`,
    );
  }

  const secret = source.BETTER_AUTH_SECRET?.trim() ?? "";
  if (secret.length < 32) {
    throw new Error(
      "BETTER_AUTH_SECRET must be at least 32 characters long. Generate one with: node -e \"console.log(require('node:crypto').randomBytes(32).toString('base64url'))\"",
    );
  }

  // Payments are confirmed only by signed webhooks.
  if (source.NODE_ENV === "production" && !source.BILLING_WEBHOOK_SECRET?.trim()) {
    throw new Error("BILLING_WEBHOOK_SECRET is required in production.");
  }

  // Read here so that a missing or malformed key stops the start, not the first share link.
  loadShareTokens(source);

  // Behind Caddy and the web proxy the API must know which hops to believe, or
  // every client shares the proxies' address (one rate-limit bucket for all).
  const trustProxy = source.TRUST_PROXY?.trim() ?? "";
  if (source.NODE_ENV === "production" && !trustProxy) {
    throw new Error("TRUST_PROXY is required in production (the proxy hop addresses, comma-separated).");
  }
  if (/^(true|\*|0\.0\.0\.0\/0|::\/0)$/i.test(trustProxy)) {
    throw new Error("TRUST_PROXY must name the proxy hops, not trust every address.");
  }
  const authRateLimit = source.AUTH_RATE_LIMIT?.trim().toLowerCase();
  if (authRateLimit && authRateLimit !== "on" && authRateLimit !== "off") {
    throw new Error("AUTH_RATE_LIMIT must be on or off.");
  }
  if (source.NODE_ENV === "production" && authRateLimit === "off") {
    throw new Error("AUTH_RATE_LIMIT cannot be off in production.");
  }

  for (const key of ["DATABASE_URL", "REDIS_URL", "APP_URL", "API_URL", "S3_ENDPOINT"] as const) {
    try {
      new URL(source[key]!);
    } catch {
      throw new Error(`${key} must be a valid absolute URL.`);
    }
  }
}

export function loadApiEnv(source: NodeJS.ProcessEnv = process.env): ApiEnv {
  const portRaw = Number(source.PORT ?? 4000);
  const rateLimitMaxRaw = Number(source.RATE_LIMIT_MAX ?? 120);
  const rateLimitWindowRaw = Number(source.RATE_LIMIT_WINDOW_MS ?? 60_000);
  // No default: scripts load this without `validateApiEnv`, and must never guess a database.
  const databaseUrl = source.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error(
      "DATABASE_URL is not set. Set it to the app_runtime connection string in the repository .env file (see .env.example).",
    );
  }

  return {
    nodeEnv: source.NODE_ENV ?? "development",
    host: source.HOST ?? (process.platform === "win32" ? "::" : "0.0.0.0"),
    port: Number.isFinite(portRaw) && portRaw > 0 ? portRaw : 4000,
    databaseUrl,
    redisUrl: source.REDIS_URL ?? "redis://localhost:6379",
    rootDomain: (source.ROOT_DOMAIN ?? "localhost").toLowerCase(),
    appDomain: (source.APP_DOMAIN ?? "app.yourdomain.com").toLowerCase(),
    apiDomain: (source.API_DOMAIN ?? "api.yourdomain.com").toLowerCase(),
    realtimeDomain: (source.REALTIME_DOMAIN ?? "ws.yourdomain.com").toLowerCase(),
    appUrl: source.APP_URL ?? "http://localhost:3000",
    apiUrl: source.API_URL ?? "http://localhost:4000",
    emailFrom: source.EMAIL_FROM ?? "noreply@yourdomain.com",
    betterAuthSecret: source.BETTER_AUTH_SECRET ?? "",
    betterAuthUrl: source.BETTER_AUTH_URL ?? source.API_URL ?? "http://localhost:4000",
    googleClientId: source.GOOGLE_CLIENT_ID?.trim() || undefined,
    googleClientSecret: source.GOOGLE_CLIENT_SECRET?.trim() || undefined,
    githubClientId: source.GITHUB_CLIENT_ID?.trim() || undefined,
    githubClientSecret: source.GITHUB_CLIENT_SECRET?.trim() || undefined,
    rateLimitMax:
      Number.isFinite(rateLimitMaxRaw) && rateLimitMaxRaw > 0 ? rateLimitMaxRaw : 120,
    rateLimitWindowMs:
      Number.isFinite(rateLimitWindowRaw) && rateLimitWindowRaw > 0
        ? rateLimitWindowRaw
        : 60_000,
    authRateLimit: source.AUTH_RATE_LIMIT?.trim().toLowerCase() !== "off",
    trustProxy: source.TRUST_PROXY?.trim() || "loopback",
    s3Endpoint: source.S3_ENDPOINT ?? "http://localhost:9000",
    s3Region: source.S3_REGION ?? "auto",
    s3Bucket: source.S3_BUCKET ?? "agency-media",
    s3AccessKeyId: source.S3_ACCESS_KEY_ID ?? "minioadmin",
    s3SecretAccessKey: source.S3_SECRET_ACCESS_KEY ?? "minioadmin_change_me",
  };
}
