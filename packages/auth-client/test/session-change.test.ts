import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkspaceAuthClient } from "../src/index.js";

afterEach(() => vi.unstubAllGlobals());

async function announces(path: string) {
  vi.stubGlobal("fetch", async () => new Response("{}", { headers: { "content-type": "application/json" } }));
  const onSessionChange = vi.fn();
  const client = createWorkspaceAuthClient({ apiUrl: "http://localhost:4000", onSessionChange });
  await client.$fetch(path, { method: "POST", body: {} });
  return onSessionChange.mock.calls.length > 0;
}

describe("requests that change who is signed in", () => {
  it.each([
    "/sign-in/email",
    "/sign-in/email-otp",
    "/sign-up/email",
    "/sign-out",
    "/two-factor/verify-totp",
    "/two-factor/verify-otp",
    "/two-factor/verify-backup-code",
    "/verify-email",
    "/email-otp/verify-email",
    "/magic-link/verify",
    "/reset-password",
    "/email-otp/reset-password",
    "/revoke-session",
    "/revoke-sessions",
    "/delete-user",
  ])("announces %s", async (path) => {
    expect(await announces(path)).toBe(true);
  });

  it.each([
    "/sign-in/magic-link",
    "/sign-in/social",
    "/organization/set-active",
    "/request-password-reset",
    "/email-otp/request-password-reset",
    "/email-otp/send-verification-otp",
    "/two-factor/send-otp",
    "/two-factor/enable",
  ])("does not announce %s", async (path) => {
    expect(await announces(path)).toBe(false);
  });
});
