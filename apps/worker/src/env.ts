import os from "node:os";
import path from "node:path";
import { loadShareTokens } from "@repo/commands";

export interface WorkerEnv {
  nodeEnv: string;
  host: string;
  healthPort: number;
  databaseUrl: string;
  redisUrl: string;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpPass: string;
  smtpSecure: boolean;
  emailFrom: string;
  emailConcurrency: number;
  s3Endpoint: string;
  s3Region: string;
  s3Bucket: string;
  s3AccessKeyId: string;
  s3SecretAccessKey: string;
  transcodeTmpDir: string;
  /** Where workspace links in emails point: `<slug>.<rootDomain>` on the app's scheme and port. */
  appUrl: string;
  rootDomain: string;
}

export function validateWorkerEnv(source: NodeJS.ProcessEnv = process.env): void {
  const required = [
    "DATABASE_URL",
    "REDIS_URL",
    "SMTP_HOST",
    "SMTP_PORT",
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
      `Worker startup configuration is incomplete. Missing required environment variables: ${missing.join(", ")}. Load the repository .env file (pnpm dev does this automatically).`,
    );
  }

  // The same keys as the API's: a mail to a guest writes the share link again.
  loadShareTokens(source);

  for (const key of ["DATABASE_URL", "REDIS_URL", "S3_ENDPOINT"] as const) {
    try {
      new URL(source[key]!);
    } catch {
      throw new Error(`${key} must be a valid absolute URL.`);
    }
  }
}

export function loadWorkerEnv(source: NodeJS.ProcessEnv = process.env): WorkerEnv {
  validateWorkerEnv(source);
  const healthPortRaw = Number(source.WORKER_HEALTH_PORT ?? 4002);
  const smtpPortRaw = Number(source.SMTP_PORT ?? 1025);
  const concurrencyRaw = Number(source.EMAIL_QUEUE_CONCURRENCY ?? 5);

  return {
    nodeEnv: source.NODE_ENV ?? "development",
    host: source.HOST ?? "0.0.0.0",
    healthPort: Number.isFinite(healthPortRaw) && healthPortRaw > 0 ? healthPortRaw : 4002,
    databaseUrl: source.DATABASE_URL!,
    redisUrl: source.REDIS_URL ?? "redis://localhost:6379",
    smtpHost: source.SMTP_HOST ?? "localhost",
    smtpPort: Number.isFinite(smtpPortRaw) && smtpPortRaw > 0 ? smtpPortRaw : 1025,
    smtpUser: source.SMTP_USER ?? "",
    smtpPass: source.SMTP_PASS ?? "",
    smtpSecure: source.SMTP_SECURE === "true",
    emailFrom: source.EMAIL_FROM ?? "noreply@yourdomain.com",
    emailConcurrency:
      Number.isFinite(concurrencyRaw) && concurrencyRaw > 0 ? concurrencyRaw : 5,
    s3Endpoint: source.S3_ENDPOINT ?? "http://localhost:9000",
    s3Region: source.S3_REGION ?? "auto",
    s3Bucket: source.S3_BUCKET ?? "agency-media",
    s3AccessKeyId: source.S3_ACCESS_KEY_ID ?? "minioadmin",
    s3SecretAccessKey: source.S3_SECRET_ACCESS_KEY ?? "minioadmin_change_me",
    appUrl: source.APP_URL ?? "http://localhost:3000",
    rootDomain: source.ROOT_DOMAIN ?? "localhost",
    transcodeTmpDir:
      source.TRANSCODE_TMP_DIR ??
      (process.platform === "win32"
        ? path.join(os.tmpdir(), "codec-transcode")
        : "/tmp/transcode"),
  };
}
