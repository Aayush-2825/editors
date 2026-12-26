import { getConfiguredAuthMethods } from "@repo/auth";
import rateLimit from "@fastify/rate-limit";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { describe, expect, it } from "vitest";
import { loadApiEnv, validateApiEnv } from "../env.js";
import type { DomainConfig } from "../lib/domain.js";
import { mapAuthEmailToWorkerJob } from "../services/email-queue.js";
import { createHealthRoutes } from "./health.js";

const domainConfig: DomainConfig = {
  nodeEnv: "test",
  rootDomain: "localhost",
  appDomain: "app.localhost",
  apiDomain: "api.localhost",
  realtimeDomain: "ws.localhost",
  appUrl: "http://localhost:3000",
  apiUrl: "http://localhost:4000",
};

describe("auth methods discovery & email job mapping", () => {
  it("exposes GET /api/v1/auth/methods with default and configured social providers", async () => {
    const app = Fastify();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    await app.register(rateLimit);

    await app.register(
      createHealthRoutes({
        checkPostgres: async () => {},
        checkRedis: async () => {},
        domainConfig,
        isWorkspaceSlugActive: async () => true,
        authMethods: getConfiguredAuthMethods({
          socialProviders: {
            google: { clientId: "gid", clientSecret: "gsec" },
          },
        }),
      }),
    );

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/auth/methods",
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      emailPassword: true,
      magicLink: true,
      emailOtp: true,
      social: {
        google: true,
        github: false,
      },
    });

    await app.close();
  });

  it("fails fast when required API configuration is missing or malformed", () => {
    expect(() => validateApiEnv({})).toThrow(/DATABASE_URL, REDIS_URL/);
    expect(() =>
      validateApiEnv({
        DATABASE_URL: "postgresql://localhost/db",
        REDIS_URL: "redis://localhost",
        ROOT_DOMAIN: "localhost",
        APP_URL: "http://localhost:3000",
        API_URL: "http://localhost:4000",
        BETTER_AUTH_SECRET: "too-short",
        EMAIL_FROM: "noreply@example.test",
        S3_ENDPOINT: "http://localhost:9000",
        S3_REGION: "auto",
        S3_BUCKET: "agency-media",
        S3_ACCESS_KEY_ID: "local",
        S3_SECRET_ACCESS_KEY: "local-secret",
      }),
    ).toThrow(/BETTER_AUTH_SECRET must be at least 32 characters/);
    expect(() =>
      validateApiEnv({
        DATABASE_URL: "postgresql://localhost/db",
        REDIS_URL: "redis://localhost",
        ROOT_DOMAIN: "localhost",
        APP_URL: "http://localhost:3000",
        API_URL: "http://localhost:4000",
        BETTER_AUTH_SECRET: "0123456789abcdef0123456789abcdef",
        EMAIL_FROM: "noreply@example.test",
        S3_ENDPOINT: "http://localhost:9000",
        S3_REGION: "auto",
        S3_BUCKET: "agency-media",
        S3_ACCESS_KEY_ID: "local",
        S3_SECRET_ACCESS_KEY: "local-secret",
      }),
    ).not.toThrow();
  });

  it("fails fast and names all missing required API environment variables", () => {
    expect(() => validateApiEnv({})).toThrow(
      /Missing required environment variables: DATABASE_URL, REDIS_URL, ROOT_DOMAIN, APP_URL, API_URL, BETTER_AUTH_SECRET, EMAIL_FROM, S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY/,
    );
  });

  it("has no default database: loading without DATABASE_URL fails", () => {
    expect(() => loadApiEnv({})).toThrow(/DATABASE_URL is not set/);
    expect(() => loadApiEnv({ DATABASE_URL: "  " })).toThrow(/DATABASE_URL is not set/);
  });

  it("parses optional OAuth env vars in loadApiEnv", () => {
    const emptyEnv = loadApiEnv({ DATABASE_URL: "postgresql://localhost/db" });
    expect(emptyEnv.googleClientId).toBeUndefined();
    expect(emptyEnv.githubClientId).toBeUndefined();

    const configured = loadApiEnv({
      DATABASE_URL: "postgresql://localhost/db",
      GOOGLE_CLIENT_ID: " g-id ",
      GOOGLE_CLIENT_SECRET: " g-secret ",
      GITHUB_CLIENT_ID: " gh-id ",
      GITHUB_CLIENT_SECRET: " gh-secret ",
    });
    expect(configured.googleClientId).toBe("g-id");
    expect(configured.googleClientSecret).toBe("g-secret");
    expect(configured.githubClientId).toBe("gh-id");
    expect(configured.githubClientSecret).toBe("gh-secret");
  });

  it("maps magic_link and email_otp AuthEmailPayload to worker BullMQ payloads", () => {
    expect(
      mapAuthEmailToWorkerJob({
        type: "magic_link",
        to: "user@acme.test",
        subject: "Magic sign-in link",
        url: "http://localhost:3000/api/auth/magic-link/verify?token=tok_1",
        recipientName: "Aria",
      }),
    ).toEqual({
      type: "magic_link",
      to: "user@acme.test",
      userName: "Aria",
      magicLinkUrl: "http://localhost:3000/api/auth/magic-link/verify?token=tok_1",
      expiresInMinutes: 5,
    });

    expect(
      mapAuthEmailToWorkerJob({
        type: "email_otp",
        to: "user@acme.test",
        subject: "Your sign-in code",
        otp: "482910",
      }),
    ).toEqual({
      type: "email_otp",
      to: "user@acme.test",
      userName: undefined,
      otp: "482910",
      expiresInMinutes: 5,
    });
  });
});
