import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { getApiBaseUrl } from "@/lib/auth-client";
import { buildUpstreamProxyHeaders, forwardApiRequest } from "@/lib/api-proxy";
import {
  buildControlPlaneOrigin,
  buildWorkspaceOrigin,
  isValidTenantSlug,
  resolveHostContext,
} from "@/lib/tenant";
import { proxy } from "@/proxy";

describe("tenant host & proxy resolution", () => {
  it("resolves control plane hosts accurately", () => {
    expect(
      resolveHostContext("localhost:3000", {
        rootDomain: "localhost",
        appDomain: "app.localhost",
      }).mode,
    ).toBe("control-plane");

    expect(
      resolveHostContext("app.yourdomain.com", {
        rootDomain: "yourdomain.com",
        appDomain: "app.yourdomain.com",
      }),
    ).toMatchObject({
      mode: "control-plane",
      slug: null,
    });
  });

  it("resolves valid tenant subdomains and rejects reserved/nested ones", () => {
    expect(
      resolveHostContext("acme.localhost:3000", {
        rootDomain: "localhost",
        appDomain: "app.localhost",
      }),
    ).toMatchObject({
      mode: "tenant",
      slug: "acme",
    });

    expect(
      resolveHostContext("based-post.yourdomain.com", {
        rootDomain: "yourdomain.com",
        appDomain: "app.yourdomain.com",
      }),
    ).toMatchObject({
      mode: "tenant",
      slug: "based-post",
    });

    expect(isValidTenantSlug("api")).toBe(false);
    expect(isValidTenantSlug("app")).toBe(false);
    expect(isValidTenantSlug("acme-studio")).toBe(true);

    expect(
      resolveHostContext("a.b.yourdomain.com", {
        rootDomain: "yourdomain.com",
        appDomain: "app.yourdomain.com",
      }).mode,
    ).toBe("control-plane");
  });

  it("builds tenant and control-plane origins preserving dev port", () => {
    expect(
      buildWorkspaceOrigin("acme", "http://localhost:3000", "localhost"),
    ).toBe("http://acme.localhost:3000");

    expect(
      buildControlPlaneOrigin(
        "http://acme.localhost:3000",
        "localhost",
        "localhost",
      ),
    ).toBe("http://localhost:3000");
  });

  it("allows /api/health to bypass tenant redirects and redirects tenant /admin", () => {
    const healthReq = new NextRequest("http://acme.localhost:3000/api/health", {
      headers: { host: "acme.localhost:3000" },
    });
    const healthRes = proxy(healthReq);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("location")).toBeNull();

    const adminReq = new NextRequest("http://localhost:3000/admin", {
      headers: { host: "acme.localhost:3000" },
    });
    const adminRes = proxy(adminReq);
    expect(adminRes.status).toBe(307);
    expect(adminRes.headers.get("location")).toBe("http://localhost:3000/admin");
  });

  it("resolves same-origin API base URL in the browser across bare and tenant hosts", () => {
    const originalUrl = window.location.href;
    Object.defineProperty(window, "location", {
      writable: true,
      value: new URL("http://acme.localhost:3000/"),
    });
    expect(getApiBaseUrl()).toBe("http://acme.localhost:3000");

    Object.defineProperty(window, "location", {
      writable: true,
      value: new URL("http://localhost:3000/"),
    });
    expect(getApiBaseUrl()).toBe("http://localhost:3000");

    Object.defineProperty(window, "location", {
      writable: true,
      value: new URL(originalUrl),
    });
  });

  it("forwards proxy headers and preserves multiple Set-Cookie values", async () => {
    const req = new NextRequest("http://acme.localhost:3000/api/auth/sign-in/email", {
      method: "POST",
      headers: {
        host: "acme.localhost:3000",
        origin: "http://acme.localhost:3000",
        cookie: "foo=bar",
        "x-workspace-slug": "acme",
        "content-type": "application/json",
      },
      body: JSON.stringify({ email: "a@b.com" }),
    });

    const forwardedHeaders = buildUpstreamProxyHeaders(req);
    expect(forwardedHeaders.get("x-forwarded-host")).toBe("acme.localhost:3000");
    expect(forwardedHeaders.get("x-workspace-slug")).toBe("acme");
    expect(forwardedHeaders.get("cookie")).toBe("foo=bar");

    const mockHeaders = new Headers({ "content-type": "application/json" });
    mockHeaders.append(
      "set-cookie",
      "better-auth.session_token=tok1; Path=/; HttpOnly",
    );
    mockHeaders.append(
      "set-cookie",
      "better-auth.session_data=dat2; Path=/; HttpOnly",
    );
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: mockHeaders,
        }),
      );

    const proxied = await forwardApiRequest(req, "/api/auth", ["sign-in", "email"]);
    expect(proxied.status).toBe(200);
    expect(proxied.headers.getSetCookie()).toEqual([
      "better-auth.session_token=tok1; Path=/; HttpOnly",
      "better-auth.session_data=dat2; Path=/; HttpOnly",
    ]);
    fetchSpy.mockRestore();
  });

  it("redirects signed-out users to /sign-in on every protected route and allows public/authenticated routes", () => {
    const controlPlaneRoot = proxy(
      new NextRequest("http://localhost:3000/", {
        headers: { host: "localhost:3000" },
      }),
    );
    expect(controlPlaneRoot.status).toBe(200);
    expect(controlPlaneRoot.headers.get("location")).toBeNull();

    for (const path of ["/", "/projects", "/team", "/payouts", "/portal", "/settings/security"]) {
      const req = new NextRequest(`http://acme.localhost:3000${path}`, {
        headers: { host: "acme.localhost:3000" },
      });
      const res = proxy(req);
      expect(res.status).toBe(307);
      const expectedRedirect =
        path === "/"
          ? "http://acme.localhost:3000/sign-in"
          : `http://acme.localhost:3000/sign-in?redirect=${encodeURIComponent(path)}`;
      expect(res.headers.get("location")).toBe(expectedRedirect);
    }

    const adminSignedOut = proxy(
      new NextRequest("http://localhost:3000/admin", {
        headers: { host: "localhost:3000" },
      }),
    );
    expect(adminSignedOut.status).toBe(307);
    expect(adminSignedOut.headers.get("location")).toBe(
      "http://localhost:3000/sign-in?redirect=%2Fadmin",
    );

    for (const pub of [
      "/sign-in",
      "/auth/link-expired",
      "/accept-invite?id=123",
      "/share/tok1",
      "/forgot-password",
    ]) {
      const res = proxy(
        new NextRequest(`http://acme.localhost:3000${pub}`, {
          headers: { host: "acme.localhost:3000" },
        }),
      );
      expect(res.status).toBe(200);
    }

    const workspacesSignedOut = proxy(
      new NextRequest("http://localhost:3000/auth/workspaces", {
        headers: { host: "localhost:3000" },
      }),
    );
    expect(workspacesSignedOut.status).toBe(307);
    expect(workspacesSignedOut.headers.get("location")).toBe(
      "http://localhost:3000/sign-in?redirect=%2Fauth%2Fworkspaces",
    );

    const rootExpiredError = proxy(
      new NextRequest("http://localhost:3000/?error=INVALID_TOKEN", {
        headers: { host: "localhost:3000" },
      }),
    );
    expect(rootExpiredError.status).toBe(307);
    expect(rootExpiredError.headers.get("location")).toBe(
      "http://localhost:3000/auth/link-expired?error=INVALID_TOKEN",
    );

    const tenantRootExpiredError = proxy(
      new NextRequest("http://acme.localhost:3000/?error=TOKEN_EXPIRED", {
        headers: { host: "acme.localhost:3000" },
      }),
    );
    expect(tenantRootExpiredError.status).toBe(307);
    expect(tenantRootExpiredError.headers.get("location")).toBe(
      "http://acme.localhost:3000/auth/link-expired?error=TOKEN_EXPIRED",
    );

    const rootAccessDeniedError = proxy(
      new NextRequest("http://localhost:3000/?error=access_denied", {
        headers: { host: "localhost:3000" },
      }),
    );
    expect(rootAccessDeniedError.status).toBe(307);
    expect(rootAccessDeniedError.headers.get("location")).toBe(
      "http://localhost:3000/sign-in?error=access_denied",
    );

    const authedRes = proxy(
      new NextRequest("http://acme.localhost:3000/projects", {
        headers: {
          host: "acme.localhost:3000",
          cookie: "better-auth.session_token=valid-token",
        },
      }),
    );
    expect(authedRes.status).toBe(200);
  });
});
