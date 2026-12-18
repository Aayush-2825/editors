import { describe, expect, it } from "vitest";
import { loadWorkerEnv, validateWorkerEnv } from "./env.js";

const validEnv = {
  DATABASE_URL: "postgresql://localhost/agency_workspace",
  REDIS_URL: "redis://localhost:6379",
  SMTP_HOST: "localhost",
  SMTP_PORT: "1025",
  EMAIL_FROM: "noreply@example.test",
  S3_ENDPOINT: "http://localhost:9000",
  S3_REGION: "auto",
  S3_BUCKET: "agency-media",
  S3_ACCESS_KEY_ID: "local-key",
  S3_SECRET_ACCESS_KEY: "local-secret",
};

describe("worker environment validation", () => {
  it("reports every missing required variable", () => {
    expect(() => validateWorkerEnv({})).toThrow(
      /Missing required environment variables: DATABASE_URL, REDIS_URL, SMTP_HOST, SMTP_PORT, EMAIL_FROM, S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY/,
    );
  });

  it("accepts complete configuration and validates URLs", () => {
    expect(() => loadWorkerEnv(validEnv)).not.toThrow();
    expect(() => validateWorkerEnv({ ...validEnv, S3_ENDPOINT: "not-a-url" })).toThrow(
      /S3_ENDPOINT must be a valid absolute URL/,
    );
  });

  it("has no default database: a missing DATABASE_URL stops startup", () => {
    expect(() => loadWorkerEnv({ ...validEnv, DATABASE_URL: undefined })).toThrow(
      /Missing required environment variables: DATABASE_URL\./,
    );
  });
});
