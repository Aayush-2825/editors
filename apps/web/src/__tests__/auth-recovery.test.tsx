import * as React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import LinkExpiredPage from "@/app/auth/link-expired/page";
import WorkspacesPickerPage from "@/app/auth/workspaces/page";
import VerifyEmailPage from "@/app/verify-email/page";
import { SignInForm } from "@/components/auth/sign-in-form";
import { WorkspacePicker } from "@/components/auth/workspace-picker";

const mocks = vi.hoisted(() => ({
  searchParams: new URLSearchParams(),
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  routerRefresh: vi.fn(),
  hasActiveSession: vi.fn(),
  getSession: vi.fn(),
  verifyEmail: vi.fn(),
  sendVerificationEmail: vi.fn(),
  magicLink: vi.fn(),
  signOut: vi.fn(),
  getLastUsedLoginMethod: vi.fn(),
  getAuthMethods: vi.fn(),
  getMe: vi.fn(),
  createAuthHandoff: vi.fn(),
}));

const routerMock = {
  push: mocks.routerPush,
  replace: mocks.routerReplace,
  refresh: mocks.routerRefresh,
};

vi.mock("next/navigation", () => ({
  useRouter: () => routerMock,
  useSearchParams: () => mocks.searchParams,
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost:3000" }),
}));

vi.mock("@/lib/auth-client", () => ({
  hasActiveSession: mocks.hasActiveSession,
  authClient: {
    getSession: mocks.getSession,
    verifyEmail: mocks.verifyEmail,
    sendVerificationEmail: mocks.sendVerificationEmail,
    signOut: mocks.signOut,
    getLastUsedLoginMethod: mocks.getLastUsedLoginMethod,
    signIn: {
      magicLink: mocks.magicLink,
      email: vi.fn(),
      emailOtp: vi.fn(),
      social: vi.fn(),
    },
    emailOtp: {
      sendVerificationOtp: vi.fn(),
    },
    twoFactor: {
      verifyTotp: vi.fn(),
      verifyBackupCode: vi.fn(),
    },
  },
}));

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      getAuthMethods: mocks.getAuthMethods,
      getMe: mocks.getMe,
      createAuthHandoff: mocks.createAuthHandoff,
    },
  };
});

describe("A9 auth recovery & verification UI", () => {
  beforeAll(() => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });

  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.searchParams = new URLSearchParams();
    mocks.hasActiveSession.mockResolvedValue(false);
    mocks.getSession.mockResolvedValue({ data: null, error: null });
    mocks.verifyEmail.mockResolvedValue({ data: { status: true }, error: null });
    mocks.sendVerificationEmail.mockResolvedValue({
      data: { status: true },
      error: null,
    });
    mocks.magicLink.mockResolvedValue({ data: { status: true }, error: null });
    mocks.signOut.mockResolvedValue({ data: { success: true }, error: null });
    mocks.getLastUsedLoginMethod.mockReturnValue(null);
    mocks.getAuthMethods.mockResolvedValue({
      emailPassword: true,
      magicLink: true,
      emailOtp: true,
      social: { google: false, github: false },
    });
  });

  describe("/auth/link-expired", () => {
    it("renders expired link recovery, prefills email, and sends a new magic link without marketing links", async () => {
      mocks.searchParams = new URLSearchParams(
        "error=INVALID_TOKEN&kind=magic-link&email=editor@acme.studio",
      );

      let resolveMagicLink!: (value: { data: { status: boolean }; error: null }) => void;
      mocks.magicLink.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveMagicLink = resolve;
          }),
      );

      render(await LinkExpiredPage());

      expect(screen.getByText("Sign-in link expired")).toBeTruthy();
      expect(
        screen.getByText(/invalid or has already been used/i),
      ).toBeTruthy();
      const emailInput = screen.getByLabelText("Work email") as HTMLInputElement;
      expect(emailInput.value).toBe("editor@acme.studio");
      expect(screen.queryByRole("link", { name: /^codec studio$/i })).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: /send a new link/i }));

      expect(
        screen.getByRole("button", { name: /sending a new link/i }),
      ).toBeTruthy();

      resolveMagicLink({ data: { status: true }, error: null });

      expect(await screen.findByText("Check your inbox")).toBeTruthy();
      expect(mocks.magicLink).toHaveBeenCalledWith({
        email: "editor@acme.studio",
        callbackURL: "http://localhost:3000/auth/workspaces",
        errorCallbackURL:
          "http://localhost:3000/auth/link-expired?kind=magic-link&email=editor%40acme.studio",
      });

      const backLink = screen
        .getAllByRole("link", { name: /back to sign in/i })
        .at(0);
      expect(backLink?.getAttribute("href")).toBe("/sign-in");
    });

    it("shows an error alert when requesting a new magic link fails", async () => {
      mocks.searchParams = new URLSearchParams("error=TOKEN_EXPIRED");
      mocks.magicLink.mockResolvedValue({
        data: null,
        error: { status: 400, message: "server text that must not show" },
      });

      render(await LinkExpiredPage());

      expect(screen.getByText(/has expired\. request a new link below/i)).toBeTruthy();
      fireEvent.change(screen.getByLabelText("Work email"), {
        target: { value: "pm@acme.studio" },
      });
      fireEvent.click(screen.getByRole("button", { name: /send a new link/i }));

      expect(await screen.findByText("Could not send link")).toBeTruthy();
      // Fixed copy only (A9): a server message could differ by address.
      expect(screen.getByText("Could not send a new link. Try again.")).toBeTruthy();
      expect(screen.queryByText(/server text/i)).toBeNull();
    });

    it("says when to try again after too many requests for a new link", async () => {
      mocks.searchParams = new URLSearchParams("error=TOKEN_EXPIRED");
      mocks.magicLink.mockResolvedValue({
        data: null,
        error: { status: 429, code: "RATE_LIMITED", message: "Too many attempts." },
      });

      render(await LinkExpiredPage());
      fireEvent.change(screen.getByLabelText("Work email"), {
        target: { value: "pm@acme.studio" },
      });
      fireEvent.click(screen.getByRole("button", { name: /send a new link/i }));

      expect(await screen.findByText("Too many attempts. Try again in a few minutes.")).toBeTruthy();
    });

    it("supports verification link recovery via sendVerificationEmail", async () => {
      mocks.searchParams = new URLSearchParams(
        "kind=verification&error=TOKEN_EXPIRED&email=maya@acme.studio",
      );

      render(await LinkExpiredPage());

      expect(screen.getByText("Verification link expired")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: /send a new link/i }));

      await waitFor(() => {
        expect(mocks.sendVerificationEmail).toHaveBeenCalledWith({
          email: "maya@acme.studio",
          callbackURL: "http://localhost:3000/verify-email?verified=1",
        });
      });
      expect(await screen.findByText("Check your inbox")).toBeTruthy();
    });
  });

  describe("/verify-email", () => {
    it("verifies token and renders confirmed state with sign-in CTA when signed out", async () => {
      mocks.searchParams = new URLSearchParams("token=tok-valid");

      let resolveVerify!: (value: { data: { status: boolean }; error: null }) => void;
      mocks.verifyEmail.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveVerify = resolve;
          }),
      );

      render(<VerifyEmailPage />);

      expect(
        screen.getByText("Checking your verification link..."),
      ).toBeTruthy();

      resolveVerify({ data: { status: true }, error: null });

      expect(await screen.findByText("Email verified")).toBeTruthy();
      const continueLink = screen.getByRole("link", {
        name: /continue to sign in/i,
      });
      expect(continueLink.getAttribute("href")).toBe("/sign-in");
    });

    it("renders pending verification state for signed-in unverified user with check and resend actions", async () => {
      mocks.getSession.mockResolvedValue({
        data: { user: { email: "editor@acme.studio", emailVerified: false } },
        error: null,
      });

      render(<VerifyEmailPage />);

      expect(await screen.findByText("Verification pending")).toBeTruthy();
      expect(screen.getByText("editor@acme.studio")).toBeTruthy();

      fireEvent.click(
        screen.getByRole("button", { name: /resend verification email/i }),
      );
      await waitFor(() => {
        expect(mocks.sendVerificationEmail).toHaveBeenCalledWith({
          email: "editor@acme.studio",
          callbackURL:
            "http://localhost:3000/verify-email?verified=1&email=editor%40acme.studio",
        });
      });
      expect(await screen.findByText("Check your inbox")).toBeTruthy();

      fireEvent.click(
        screen.getByRole("button", { name: /check verification status/i }),
      );
      expect(await screen.findByText("Not verified yet")).toBeTruthy();

      mocks.getSession.mockResolvedValue({
        data: { user: { email: "editor@acme.studio", emailVerified: true } },
        error: null,
      });
      fireEvent.click(
        screen.getByRole("button", { name: /check verification status/i }),
      );
      expect(await screen.findByText("Email verified")).toBeTruthy();
      expect(
        screen.getByRole("link", { name: /open workspace/i }).getAttribute("href"),
      ).toBe("/auth/workspaces");
    });

    it("renders expired token recovery when Better Auth redirects back with ?error=TOKEN_EXPIRED", async () => {
      mocks.searchParams = new URLSearchParams(
        "error=TOKEN_EXPIRED&email=client@northstar.test",
      );

      render(<VerifyEmailPage />);

      expect(await screen.findByText("Verification link failed")).toBeTruthy();
      expect(
        screen.getByText(/verification link has expired/i),
      ).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: /send a new link/i }));

      await waitFor(() => {
        expect(mocks.sendVerificationEmail).toHaveBeenCalledWith({
          email: "client@northstar.test",
          callbackURL:
            "http://localhost:3000/verify-email?verified=1&email=client%40northstar.test",
        });
      });
      expect(await screen.findByText("Check your inbox")).toBeTruthy();
    });

    it("renders verified confirmation when redirected back with ?verified=1", async () => {
      mocks.searchParams = new URLSearchParams("verified=1");

      render(<VerifyEmailPage />);

      expect(await screen.findByText("Email verified")).toBeTruthy();
    });
  });

  describe("/auth/workspaces", () => {
    it("renders multi-workspace picker and routes client_reviewer to /portal via handoff", async () => {
      // As the browser would send it: where to, how, and with what.
      const sent: object[] = [];
      vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(function (this: HTMLFormElement) {
        sent.push({ method: this.method, action: this.action, isConnected: this.isConnected, ...Object.fromEntries(new FormData(this)) });
      });
      mocks.hasActiveSession.mockResolvedValue(true);
      mocks.getMe.mockResolvedValue({
        user: {
          id: "u-1",
          email: "maya@northstar.com",
          emailVerified: true,
          name: "Maya",
          isPlatformAdmin: false,
          twoFactorEnabled: false,
        },
        memberships: [
          {
            id: "m-1",
            workspaceId: "w-1",
            workspaceName: "Starship Studio",
            workspaceSlug: "starship",
            workspaceStatus: "active",
            role: "editor",
            employmentType: "in_house",
            clientId: null,
            createdAt: "2026-12-01T00:00:00Z",
          },
          {
            id: "m-2",
            workspaceId: "w-2",
            workspaceName: "Nimbus Brand",
            workspaceSlug: "nimbus",
            workspaceStatus: "read_only",
            role: "client_reviewer",
            employmentType: "client_contact",
            clientId: "c-1",
            createdAt: "2026-12-02T00:00:00Z",
          },
        ],
        consents: [],
      });
      mocks.createAuthHandoff.mockResolvedValue({
        token: "handoff-tok-1",
        targetSlug: "nimbus",
      });

      render(<WorkspacePicker />);

      expect(await screen.findByText("Starship Studio")).toBeTruthy();
      expect(screen.getByText("Nimbus Brand")).toBeTruthy();
      expect(screen.queryByText("w-1")).toBeNull();

      const openButtons = screen.getAllByRole("button", {
        name: /open workspace/i,
      });
      fireEvent.click(openButtons[1]!);

      await waitFor(() => {
        expect(mocks.createAuthHandoff).toHaveBeenCalledWith(
          "nimbus",
          "/portal",
        );
        expect(sent).toEqual([
          { method: "post", action: "http://nimbus.localhost:3000/api/v1/auth/handoff/consume", isConnected: true, token: "handoff-tok-1" },
        ]);
      });
      // The token is in no address, and not left in the page.
      expect(document.body.innerHTML).not.toContain("handoff-tok-1");
    });

    it("shows empty state when user has no workspace memberships", async () => {
      mocks.hasActiveSession.mockResolvedValue(true);
      mocks.getMe.mockResolvedValue({
        user: {
          id: "u-2",
          email: "new@studio.test",
          emailVerified: true,
          name: "New User",
          isPlatformAdmin: false,
          twoFactorEnabled: false,
        },
        memberships: [],
        consents: [],
      });

      render(<WorkspacesPickerPage />);

      expect(await screen.findByText("No workspace access")).toBeTruthy();
      // An invitation is opened from its email link, which carries its id;
      // a bare /accept-invite button would lead nowhere (A9).
      expect(screen.getByText(/ask your studio.s owner or project manager for an invitation/i)).toBeTruthy();
      expect(screen.queryByRole("link", { name: /accept invitation/i })).toBeNull();
    });

    it("shows error state and retries when loading workspaces fails", async () => {
      mocks.hasActiveSession.mockResolvedValue(true);
      mocks.getMe.mockRejectedValueOnce(new Error("Service unavailable"));

      render(<WorkspacePicker />);

      expect(await screen.findByText("Could not load workspaces")).toBeTruthy();
      // The thrown text is never shown; the page says its own sentence.
      expect(screen.getByText("Could not load your workspaces. Try again.")).toBeTruthy();
      expect(screen.queryByText("Service unavailable")).toBeNull();

      mocks.getMe.mockResolvedValueOnce({
        user: {
          id: "u-1",
          email: "editor@acme.test",
          emailVerified: true,
          name: "Editor",
          isPlatformAdmin: false,
          twoFactorEnabled: false,
        },
        memberships: [],
        consents: [],
      });
      fireEvent.click(screen.getByRole("button", { name: /try again/i }));

      expect(await screen.findByText("No workspace access")).toBeTruthy();
    });
  });

  describe("SignInForm initial error display", () => {
    it("displays initial auth error banner when redirected back with an error", async () => {
      render(
        <SignInForm
          workspaceSlug="acme"
          initialError="Sign-in was canceled or could not be completed. Try again."
        />,
      );

      await waitFor(() => {
        expect(mocks.getAuthMethods).toHaveBeenCalledTimes(1);
      });

      expect(screen.getByText("Sign-in error")).toBeTruthy();
      expect(
        screen.getByText(
          "Sign-in was canceled or could not be completed. Try again.",
        ),
      ).toBeTruthy();
    });
  });
});

describe("authErrorMessage", () => {
  it("maps known codes to fixed copy and hides everything else", async () => {
    const { authErrorMessage, formatRetryAfter } = await import("@/lib/auth-errors");
    expect(authErrorMessage({ status: 429 }, "x")).toBe("Too many attempts. Try again in a few minutes.");
    expect(authErrorMessage({ status: 429, retryAfterSeconds: 30 }, "x")).toBe("Too many attempts. Try again in 30 seconds.");
    expect(formatRetryAfter(61)).toBe("in 2 minutes");
    expect(formatRetryAfter(60)).toBe("in 1 minute");
    expect(authErrorMessage({ status: 403, code: "INVITE_REQUIRED" }, "x")).toMatch(/needs a valid invitation/);
    expect(authErrorMessage({ status: 403, code: "EMAIL_NOT_VERIFIED" }, "x")).toBe(
      "Verify your email first: open the link we sent you. If it has expired, sign in with an emailed code instead.",
    );
    expect(authErrorMessage({ status: 503, code: "AUTH_TEMPORARILY_UNAVAILABLE" }, "x")).toBe(
      "Sign-in is briefly unavailable. Try again in a minute.",
    );
    expect(authErrorMessage({ status: 400, code: "USER_ALREADY_EXISTS" }, "fallback")).toBe("fallback");
    expect(authErrorMessage(null, "fallback")).toBe("fallback");
  });
});
