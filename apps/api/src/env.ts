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
  s3Endpoint: string;
  s3Region: string;
  s3Bucket: string;
  s3AccessKeyId: string;
  s3SecretAccessKey: string;
}

export function loadApiEnv(source: NodeJS.ProcessEnv = process.env): ApiEnv {
  const portRaw = Number(source.PORT ?? 4000);
  const rateLimitMaxRaw = Number(source.RATE_LIMIT_MAX ?? 120);
  const rateLimitWindowRaw = Number(source.RATE_LIMIT_WINDOW_MS ?? 60_000);

  return {
    nodeEnv: source.NODE_ENV ?? "development",
    host: source.HOST ?? (process.platform === "win32" ? "::" : "0.0.0.0"),
    port: Number.isFinite(portRaw) && portRaw > 0 ? portRaw : 4000,
    databaseUrl:
      source.DATABASE_URL ??
      "postgresql://postgres:postgres_dev_password_change_me@localhost:5432/agency_workspace",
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
    s3Endpoint: source.S3_ENDPOINT ?? "http://localhost:9000",
    s3Region: source.S3_REGION ?? "auto",
    s3Bucket: source.S3_BUCKET ?? "agency-media",
    s3AccessKeyId: source.S3_ACCESS_KEY_ID ?? "minioadmin",
    s3SecretAccessKey: source.S3_SECRET_ACCESS_KEY ?? "minioadmin_change_me",
  };
}
