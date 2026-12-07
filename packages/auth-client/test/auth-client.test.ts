import { describe, expect, it } from "vitest";
import {
  canClientInviteRoleHint,
  canClientUpdateRoleHint,
  createWorkspaceAuthClient,
  hasClientRoleHint,
} from "../src/index.js";

describe("@repo/auth-client", () => {
  it("creates a browser-safe Better Auth client with organization, twoFactor, magicLink, emailOTP, and lastLoginMethod plugins", () => {
    const client = createWorkspaceAuthClient({
      apiUrl: "http://localhost:4000",
      rootDomain: "localhost",
    });

    expect(typeof client.useSession).toBe("function");
    expect(typeof client.signIn.email).toBe("function");
    expect(typeof client.signIn.magicLink).toBe("function");
    expect(typeof client.signIn.emailOtp).toBe("function");
    expect(typeof client.signIn.social).toBe("function");
    expect(typeof client.emailOtp.sendVerificationOtp).toBe("function");
    expect(typeof client.getLastUsedLoginMethod).toBe("function");
    expect(typeof client.isLastUsedLoginMethod).toBe("function");
    expect(client.organization).toBeDefined();
    expect(client.twoFactor).toBeDefined();
  });

  it("evaluates UI role gating hints accurately", () => {
    expect(hasClientRoleHint("agency_owner", ["agency_owner", "project_manager"])).toBe(
      true,
    );
    expect(hasClientRoleHint("client_reviewer", ["agency_owner"])).toBe(false);
    expect(hasClientRoleHint(null, ["editor"])).toBe(false);

    expect(canClientInviteRoleHint("agency_owner", "project_manager")).toBe(true);
    expect(canClientInviteRoleHint("project_manager", "editor")).toBe(true);
    expect(canClientInviteRoleHint("project_manager", "agency_owner")).toBe(false);
    expect(canClientUpdateRoleHint("project_manager", "editor", "scriptwriter")).toBe(true);
    expect(canClientUpdateRoleHint("editor", "editor", "scriptwriter")).toBe(false);
  });
});
