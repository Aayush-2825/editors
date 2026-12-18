import { describe, expect, it } from "vitest";
import { validateRealtimeEnv } from "./env.js";

const validEnv = {
  DATABASE_URL: "postgresql://localhost/agency_workspace",
  REDIS_URL: "redis://localhost:6379",
  BETTER_AUTH_SECRET: "0123456789abcdef0123456789abcdef",
  API_URL: "http://localhost:4000",
  APP_URL: "http://localhost:3000",
  ROOT_DOMAIN: "localhost",
};

describe("realtime environment validation", () => {
  it("reports every missing required variable", () => {
    expect(() => validateRealtimeEnv({})).toThrow(
      /Missing required environment variables: DATABASE_URL, REDIS_URL, BETTER_AUTH_SECRET, API_URL, APP_URL, ROOT_DOMAIN/,
    );
  });

  it("accepts complete configuration and rejects short secrets", () => {
    expect(() => validateRealtimeEnv(validEnv)).not.toThrow();
    expect(() => validateRealtimeEnv({ ...validEnv, BETTER_AUTH_SECRET: "short" })).toThrow(
      /BETTER_AUTH_SECRET must be at least 32 characters/,
    );
  });

  it("has no default database: a missing DATABASE_URL stops startup", () => {
    expect(() => validateRealtimeEnv({ ...validEnv, DATABASE_URL: undefined })).toThrow(
      /Missing required environment variables: DATABASE_URL\./,
    );
  });
});
