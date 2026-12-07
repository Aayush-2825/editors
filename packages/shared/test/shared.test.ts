import { describe, expect, it } from "vitest";
import {
  authMethodsSummarySchema,
  buildControlPlaneOrigin,
  buildTenantOrigin,
  canInviteRole,
  canUpdateMemberRole,
  createWorkspaceSchema,
  getCrossSubdomainCookieDomain,
  invitationInputSchema,
  isTrustedWorkspaceOrigin,
  isValidWorkspaceSlug,
  parseTenantHost,
  roleUpdateSchema,
  TENANT_ROLES,
  WORKSPACE_ROLES,
} from "../src/index.js";

describe("@repo/shared roles and RBAC helpers", () => {
  it("defines the 6 workspace roles and 5 tenant roles", () => {
    expect(WORKSPACE_ROLES).toEqual([
      "platform_admin",
      "agency_owner",
      "project_manager",
      "editor",
      "scriptwriter",
      "client_reviewer",
    ]);
    expect(TENANT_ROLES).toEqual([
      "agency_owner",
      "project_manager",
      "editor",
      "scriptwriter",
      "client_reviewer",
    ]);
  });

  it("enforces invitation role matrix", () => {
    expect(canInviteRole("platform_admin", "agency_owner", true)).toBe(true);
    expect(canInviteRole("agency_owner", "project_manager")).toBe(true);
    expect(canInviteRole("project_manager", "editor")).toBe(true);
    expect(canInviteRole("project_manager", "client_reviewer")).toBe(true);
    expect(canInviteRole("project_manager", "agency_owner")).toBe(false);
    expect(canInviteRole("editor", "editor")).toBe(false);
    expect(canInviteRole("scriptwriter", "client_reviewer")).toBe(false);
    expect(canInviteRole("client_reviewer", "client_reviewer")).toBe(false);
  });

  it("enforces member role update matrix", () => {
    expect(canUpdateMemberRole("agency_owner", "editor", "project_manager")).toBe(true);
    expect(canUpdateMemberRole("project_manager", "editor", "scriptwriter")).toBe(true);
    expect(canUpdateMemberRole("project_manager", "editor", "agency_owner")).toBe(false);
    expect(canUpdateMemberRole("project_manager", "agency_owner", "editor")).toBe(false);
    expect(canUpdateMemberRole("editor", "editor", "scriptwriter")).toBe(false);
  });
});

describe("@repo/shared tenant slugs, hosts, and origins", () => {
  it("validates workspace slugs and rejects reserved or malformed slugs", () => {
    expect(isValidWorkspaceSlug("acme-studio")).toBe(true);
    expect(isValidWorkspaceSlug("cut123")).toBe(true);
    expect(isValidWorkspaceSlug("ab")).toBe(false);
    expect(isValidWorkspaceSlug("-acme")).toBe(false);
    expect(isValidWorkspaceSlug("acme-")).toBe(false);
    expect(isValidWorkspaceSlug("acme--studio")).toBe(false);
    expect(isValidWorkspaceSlug("app")).toBe(false);
    expect(isValidWorkspaceSlug("api")).toBe(false);
    expect(isValidWorkspaceSlug("portal")).toBe(false);
  });

  it("parses localhost and production tenant hosts", () => {
    expect(parseTenantHost("localhost:3000", { rootDomain: "localhost" })).toEqual({
      kind: "control_plane",
      slug: null,
      hostname: "localhost",
    });

    expect(parseTenantHost("acme.localhost:3000", { rootDomain: "localhost" })).toEqual({
      kind: "tenant",
      slug: "acme",
      hostname: "acme.localhost",
    });

    expect(
      parseTenantHost("app.studioops.io", {
        rootDomain: "studioops.io",
        appDomain: "app.studioops.io",
        apiDomain: "api.studioops.io",
      }),
    ).toEqual({
      kind: "control_plane",
      slug: null,
      hostname: "app.studioops.io",
    });

    expect(
      parseTenantHost("framehouse.studioops.io", {
        rootDomain: "studioops.io",
        appDomain: "app.studioops.io",
      }),
    ).toEqual({
      kind: "tenant",
      slug: "framehouse",
      hostname: "framehouse.studioops.io",
    });

    expect(
      parseTenantHost("evil.sub.studioops.io", {
        rootDomain: "studioops.io",
        appDomain: "app.studioops.io",
      }).kind,
    ).toBe("unknown");
  });

  it("computes cross-subdomain cookie domain safely for dev vs prod", () => {
    expect(getCrossSubdomainCookieDomain("localhost")).toBeUndefined();
    expect(getCrossSubdomainCookieDomain("127.0.0.1")).toBeUndefined();
    expect(getCrossSubdomainCookieDomain("lvh.me")).toBe(".lvh.me");
    expect(getCrossSubdomainCookieDomain("studioops.io")).toBe(".studioops.io");
  });

  it("validates trusted workspace origins", () => {
    const opts = {
      rootDomain: "studioops.io",
      appDomain: "app.studioops.io",
      apiDomain: "api.studioops.io",
      isActiveSlug: (slug: string) => slug === "acme",
    };

    expect(isTrustedWorkspaceOrigin("https://app.studioops.io", opts)).toBe(true);
    expect(isTrustedWorkspaceOrigin("https://acme.studioops.io", opts)).toBe(true);
    expect(isTrustedWorkspaceOrigin("https://inactive.studioops.io", opts)).toBe(false);
    expect(isTrustedWorkspaceOrigin("http://acme.studioops.io", opts)).toBe(false);
    expect(isTrustedWorkspaceOrigin("https://evil.com", opts)).toBe(false);

    expect(buildTenantOrigin("acme", { rootDomain: "localhost", port: 3000 })).toBe(
      "http://acme.localhost:3000",
    );
    expect(
      buildControlPlaneOrigin({
        rootDomain: "studioops.io",
        appDomain: "app.studioops.io",
      }),
    ).toBe("https://app.studioops.io");
  });
});

describe("@repo/shared Zod contracts", () => {
  it("requires clientId for client_reviewer and rejects it for internal roles", () => {
    const validClientInvite = invitationInputSchema.safeParse({
      email: "Client@Acme.com",
      role: "client_reviewer",
      clientId: "client_123",
      projectIds: ["proj_1"],
    });
    expect(validClientInvite.success).toBe(true);
    if (validClientInvite.success) {
      expect(validClientInvite.data.email).toBe("client@acme.com");
      expect(validClientInvite.data.employmentType).toBe("client_contact");
    }

    const missingClientId = invitationInputSchema.safeParse({
      email: "client@acme.com",
      role: "client_reviewer",
    });
    expect(missingClientId.success).toBe(false);

    const internalWithClientId = roleUpdateSchema.safeParse({
      role: "editor",
      clientId: "client_123",
    });
    expect(internalWithClientId.success).toBe(false);
  });

  it("validates workspace creation payload", () => {
    const parsed = createWorkspaceSchema.safeParse({
      name: "FrameHouse Studio",
      slug: "FrameHouse",
      ownerEmail: "Owner@FrameHouse.io",
      ownerName: "Maya",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.slug).toBe("framehouse");
      expect(parsed.data.setupFeeStatus).toBe("pending");
      expect(parsed.data.payoutsEnabled).toBe(false);
    }
  });

  it("validates AuthMethodsSummary payload", () => {
    const parsed = authMethodsSummarySchema.safeParse({
      emailPassword: true,
      magicLink: true,
      emailOtp: true,
      social: { google: true, github: false },
    });
    expect(parsed.success).toBe(true);
  });
});
