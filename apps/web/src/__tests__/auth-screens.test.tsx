import * as React from "react";
import { toast as sonner } from "@repo/ui";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import AcceptInvitePage from "@/app/accept-invite/page";
import ForgotPasswordPage from "@/app/forgot-password/page";
import ResetPasswordPage from "@/app/reset-password/page";
import LinkExpiredPage from "@/app/auth/link-expired/page";
import { passwordStrength } from "@/components/auth/password-strength";
import { SignInForm } from "@/components/auth/sign-in-form";

const RAW = "server text that must not show";

const mocks = vi.hoisted(() => ({
  params: new URLSearchParams(),
  signIn: vi.fn(),
  emailOtp: vi.fn(),
  sendOtp: vi.fn(),
  verifyTotp: vi.fn(),
  verifyBackupCode: vi.fn(),
  requestPasswordReset: vi.fn(),
  resetPassword: vi.fn(),
  getInvitation: vi.fn(),
  getAuthMethods: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => mocks.params,
}));

vi.mock("@/lib/tenant", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tenant")>()),
  resolveHostContext: () => ({ mode: "tenant", slug: "acme" }),
}));

vi.mock("@/lib/auth-client", () => ({
  hasActiveSession: vi.fn().mockResolvedValue(false),
  authClient: {
    getLastUsedLoginMethod: () => null,
    signIn: { email: mocks.signIn, emailOtp: mocks.emailOtp, magicLink: vi.fn(), social: vi.fn() },
    emailOtp: { sendVerificationOtp: mocks.sendOtp },
    twoFactor: { verifyTotp: mocks.verifyTotp, verifyBackupCode: mocks.verifyBackupCode },
    requestPasswordReset: mocks.requestPasswordReset,
    resetPassword: mocks.resetPassword,
  },
}));

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return {
    ...actual,
    api: { ...actual.api, getAuthMethods: mocks.getAuthMethods, getInvitation: mocks.getInvitation },
  };
});

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.params = new URLSearchParams();
  mocks.getAuthMethods.mockResolvedValue({
    emailPassword: true,
    magicLink: true,
    emailOtp: true,
    social: { google: false, github: false },
  });
});

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label, { selector: "input" }), { target: { value } });
const press = (name: RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const autocomplete = (label: string) =>
  screen.getByLabelText(label, { selector: "input" }).getAttribute("autocomplete");

/** The words sit in a polite live region, and that region has focus. */
const expectAnnounced = async (copy: string) => {
  const text = await screen.findByText(copy);
  const region = text.closest("[aria-live]");
  expect(region?.getAttribute("aria-live")).toBe("polite");
  await waitFor(() => expect(document.activeElement).toBe(region));
  expect(screen.queryByText(RAW)).toBeNull();
};

const signInWithPassword = () => {
  type("Work email", "maya@acme.test");
  type("Password", "a-long-test-password");
  press(/^sign in$/i);
};

describe("sign-in", () => {
  it.each([
    ["INVALID_EMAIL_OR_PASSWORD", 401, "Invalid email or password."],
    ["EMAIL_NOT_VERIFIED", 403, "Verify your email first: open the link we sent you. If it has expired, sign in with an emailed code instead."],
    ["RATE_LIMITED", 429, "Too many attempts. Try again in a few minutes."],
    ["SOMETHING_NEW", 500, "Unable to sign in. Check your credentials."],
  ])("maps %s to fixed copy, announced and focused", async (code, status, copy) => {
    mocks.signIn.mockResolvedValue({ error: { code, status, message: RAW } });
    render(<SignInForm workspaceSlug="acme" />);
    signInWithPassword();
    await expectAnnounced(copy);
  });

  it("labels the fields and marks them for password managers", () => {
    render(<SignInForm workspaceSlug="acme" />);
    expect(autocomplete("Work email")).toBe("email");
    expect(autocomplete("Password")).toBe("current-password");
  });

  it("takes an emailed code in one numeric one-time-code field", async () => {
    mocks.sendOtp.mockResolvedValue({ error: null });
    mocks.emailOtp.mockResolvedValue({ error: { status: 400, code: "INVALID_OTP", message: RAW } });
    render(<SignInForm workspaceSlug="acme" defaultEmail="maya@acme.test" />);
    fireEvent.mouseDown(screen.getByRole("tab", { name: /email otp/i }));
    press(/send 6-digit code/i);

    const code = (await screen.findByLabelText("6-digit code")) as HTMLInputElement;
    expect(code.getAttribute("autocomplete")).toBe("one-time-code");
    expect(code.getAttribute("inputmode")).toBe("numeric");
    type("6-digit code", "12 34-5678");
    expect(code.value).toBe("123456");
    press(/verify & sign in/i);
    await expectAnnounced("Invalid or expired 6-digit email code.");
    expect(mocks.emailOtp).toHaveBeenCalledWith({ email: "maya@acme.test", otp: "123456" });
  });
});

describe("two-factor step", () => {
  const reachTwoFactor = async () => {
    mocks.signIn.mockResolvedValue({ data: { twoFactorRedirect: true }, error: null });
    render(<SignInForm workspaceSlug="acme" />);
    signInWithPassword();
    return (await screen.findByLabelText("6-digit TOTP code")) as HTMLInputElement;
  };

  it("announces the step with an info toast, not a success one", async () => {
    const info = vi.spyOn(sonner, "info");
    const success = vi.spyOn(sonner, "success");
    await reachTwoFactor();
    expect(info).toHaveBeenCalledWith("Two-factor verification required.");
    expect(success).not.toHaveBeenCalled();
  });

  it("takes six digits and verifies them, with trust-device as the server offers it", async () => {
    mocks.verifyTotp.mockResolvedValue({ error: { status: 401, code: "INVALID_CODE", message: RAW } });
    const code = await reachTwoFactor();
    expect(code.getAttribute("autocomplete")).toBe("one-time-code");
    expect(document.activeElement).toBe(code);
    type("6-digit TOTP code", "12345");
    press(/verify & continue/i);
    expect(mocks.verifyTotp).not.toHaveBeenCalled();
    type("6-digit TOTP code", "123456");
    press(/verify & continue/i);
    await expectAnnounced("Invalid 6-digit authenticator code.");
    expect(mocks.verifyTotp).toHaveBeenCalledWith({ code: "123456", trustDevice: true });
  });

  it("offers a backup code instead", async () => {
    mocks.verifyBackupCode.mockResolvedValue({ error: { status: 401, message: RAW } });
    await reachTwoFactor();
    fireEvent.mouseDown(screen.getByRole("tab", { name: /backup code/i }));
    expect(autocomplete("Recovery backup code")).toBe("one-time-code");
    type("Recovery backup code", "abcd-efgh");
    fireEvent.click(screen.getByRole("checkbox", { name: /trust this browser/i }));
    press(/verify & continue/i);
    await expectAnnounced("Invalid backup recovery code.");
    expect(mocks.verifyBackupCode).toHaveBeenCalledWith({ code: "abcd-efgh", trustDevice: false });
  });
});

describe("accept invitation", () => {
  beforeEach(() => {
    mocks.params = new URLSearchParams("id=inv-1");
    mocks.getInvitation.mockResolvedValue({
      invitation: {
        id: "inv-1",
        workspaceId: "ws-1",
        workspaceName: "Acme",
        workspaceSlug: "acme",
        email: "editor@acme.test",
        role: "editor",
        status: "pending",
        isExpired: false,
      },
    });
  });

  it("shows the invited email locked", async () => {
    render(<AcceptInvitePage />);
    const email = (await screen.findByLabelText("Invited email")) as HTMLInputElement;
    expect(email.value).toBe("editor@acme.test");
    expect(email.readOnly).toBe(true);
    expect(email.getAttribute("autocomplete")).toBe("email");
    expect(screen.getByText("Editor")).toBeTruthy();
  });

  it("says the password strength in words as it is typed", async () => {
    render(<AcceptInvitePage />);
    await screen.findByLabelText("Create password");
    expect(autocomplete("Create password")).toBe("new-password");
    expect(screen.getByText("Use at least 12 characters.")).toBeTruthy();
    type("Create password", "short");
    expect(screen.getByText("Too short: use at least 12 characters.")).toBeTruthy();
    type("Create password", "onlylowercase");
    expect(screen.getByText("Fair password: longer or more varied is stronger.")).toBeTruthy();
    type("Create password", "Mixed-Case-123");
    expect(screen.getByText("Strong password.")).toBeTruthy();
  });

  it("does not offer social sign-up, which invitations do not support", async () => {
    render(<AcceptInvitePage />);
    await screen.findByLabelText("Invited email");
    expect(screen.queryByRole("button", { name: /google|github/i })).toBeNull();
  });
});

describe("passwordStrength", () => {
  it("has three filled levels and never calls repeats strong", () => {
    expect(passwordStrength("").level).toBe(0);
    expect(passwordStrength("abc").level).toBe(1);
    expect(passwordStrength("aaaaaaaaaaaaaaaaaaaa").level).toBe(2);
    expect(passwordStrength("abcdefghijklmnop").level).toBe(3);
  });
});

describe("forgot password", () => {
  const request = async (email: string) => {
    render(<ForgotPasswordPage />);
    type("Account email", email);
    press(/send reset link/i);
    const title = await screen.findByText("Check your inbox");
    const message = title.parentElement!.textContent!;
    cleanup();
    return message.replace(email, "<email>");
  };

  it("says the same thing whether or not the address has an account", async () => {
    mocks.requestPasswordReset.mockResolvedValueOnce({ data: { status: true }, error: null });
    const known = await request("known@acme.test");
    mocks.requestPasswordReset.mockResolvedValueOnce({ data: null, error: null });
    const unknown = await request("nobody@acme.test");
    expect(unknown).toBe(known);
    expect(known).toContain("If an active account exists for <email>");
  });

  it("shows fixed copy when the request is refused", async () => {
    mocks.requestPasswordReset.mockResolvedValue({ error: { status: 400, message: RAW } });
    render(<ForgotPasswordPage />);
    expect(autocomplete("Account email")).toBe("email");
    type("Account email", "maya@acme.test");
    press(/send reset link/i);
    await expectAnnounced("Could not send password reset email.");
  });
});

describe("reset password", () => {
  beforeEach(() => {
    mocks.params = new URLSearchParams("token=tok");
  });

  it("sends focus to the field that was refused", async () => {
    render(<ResetPasswordPage />);
    expect(autocomplete("New password")).toBe("new-password");
    expect(autocomplete("Confirm password")).toBe("new-password");
    type("New password", "a-long-test-password");
    type("Confirm password", "something-else-long");
    press(/set new password/i);
    expect(screen.getByText("Passwords do not match.").closest("[aria-live]")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText("Confirm password"));
    expect(mocks.resetPassword).not.toHaveBeenCalled();
  });

  it("maps a refused token to fixed copy", async () => {
    mocks.resetPassword.mockResolvedValue({ error: { status: 400, code: "INVALID_TOKEN", message: RAW } });
    render(<ResetPasswordPage />);
    type("New password", "a-long-test-password");
    type("Confirm password", "a-long-test-password");
    press(/set new password/i);
    await expectAnnounced("This link is invalid or has expired. Request a new one.");
  });
});

describe("link expired", () => {
  it("is a labelled form in the centred card", () => {
    mocks.params = new URLSearchParams("error=TOKEN_EXPIRED");
    render(<LinkExpiredPage />);
    expect(screen.getByRole("main").getAttribute("data-density")).toBe("comfortable");
    expect(autocomplete("Work email")).toBe("email");
    expect(screen.getByText("This sign-in link has expired. Request a new link below.")).toBeTruthy();
  });
});
