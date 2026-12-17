import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registerBetterAuthRoutes } from "./better-auth.js";

describe("Better Auth Fastify mount", () => {
  it("forwards multi-value Set-Cookie headers without overwriting session_token or session_data", async () => {
    const app = Fastify();

    registerBetterAuthRoutes(app, {
      enabledPaths: ["/sign-in/email", "/sign-up/email"],
      auth: {
        handler: async () => {
          const headers = new Headers({
            "content-type": "application/json",
          });
          headers.append(
            "set-cookie",
            "better-auth.session_token=tok_123; Path=/; HttpOnly; SameSite=Lax",
          );
          headers.append(
            "set-cookie",
            "better-auth.session_data=data_456; Path=/; HttpOnly; SameSite=Lax",
          );

          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers,
          });
        },
      },
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      payload: { email: "owner@acme.test", password: "StrongPassword123!" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });

    const setCookieHeader = response.headers["set-cookie"];
    expect(Array.isArray(setCookieHeader)).toBe(true);
    expect(setCookieHeader).toHaveLength(2);
    expect(setCookieHeader).toEqual([
      "better-auth.session_token=tok_123; Path=/; HttpOnly; SameSite=Lax",
      "better-auth.session_data=data_456; Path=/; HttpOnly; SameSite=Lax",
    ]);

    await app.close();
  });

  it("supports blocking public sign-up via onBeforeAuthRequest hook", async () => {
    const app = Fastify();

    registerBetterAuthRoutes(app, {
      enabledPaths: ["/sign-in/email", "/sign-up/email"],
      auth: {
        handler: async () =>
          new Response(JSON.stringify({ shouldNotReach: true }), { status: 200 }),
      },
      onBeforeAuthRequest: async (request, reply) => {
        if (request.url.startsWith("/api/auth/sign-up/")) {
          await reply.status(403).send({
            code: "INVITE_ONLY",
            message: "Public signup is disabled. Use a workspace invitation.",
          });
        }
      },
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      payload: { email: "stranger@example.com", password: "StrongPassword123!", name: "Stranger" },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: "INVITE_ONLY" });

    await app.close();
  });

  it("preserves host-only Set-Cookie attributes and session-only vs persistent rememberMe max-age", async () => {
    const app = Fastify();

    registerBetterAuthRoutes(app, {
      enabledPaths: ["/sign-in/email", "/sign-up/email"],
      auth: {
        handler: async (req) => {
          const body = (await req.json()) as { rememberMe?: boolean };
          const headers = new Headers({ "content-type": "application/json" });
          const maxAgeAttr = body.rememberMe === false ? "" : "; Max-Age=604800";
          headers.append(
            "set-cookie",
            `better-auth.session_token=tok_iso${maxAgeAttr}; Path=/; HttpOnly; SameSite=Lax`,
          );
          return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
        },
      },
    });

    const sessionOnlyRes = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      payload: { email: "user@acme.test", password: "StrongPassword123!", rememberMe: false },
    });
    const sessionOnlyCookie = String(sessionOnlyRes.headers["set-cookie"]);
    expect(sessionOnlyCookie).not.toMatch(/Domain=/i);
    expect(sessionOnlyCookie).not.toMatch(/Max-Age=/i);

    const rememberedRes = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      payload: { email: "user@acme.test", password: "StrongPassword123!", rememberMe: true },
    });
    const rememberedCookie = String(rememberedRes.headers["set-cookie"]);
    expect(rememberedCookie).not.toMatch(/Domain=/i);
    expect(rememberedCookie).toMatch(/Max-Age=604800/i);

    await app.close();
  });
});
