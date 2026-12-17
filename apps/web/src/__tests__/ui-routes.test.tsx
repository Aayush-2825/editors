import * as React from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AuthFrame } from "@/components/auth/auth-frame";
import { SignInForm } from "@/components/auth/sign-in-form";
import { ClientPortalShell } from "@/components/portal/client-portal-shell";

const {
  mockGetAuthMethods,
  mockGetLastUsedLoginMethod,
  mockSignInEmail,
  mockSignInMagicLink,
  mockSignInEmailOtp,
  mockSendVerificationOtp,
  mockSignInSocial,
} = vi.hoisted(() => ({
  mockGetAuthMethods: vi.fn(),
  mockGetLastUsedLoginMethod: vi.fn(),
  mockSignInEmail: vi.fn(),
  mockSignInMagicLink: vi.fn(),
  mockSignInEmailOtp: vi.fn(),
  mockSendVerificationOtp: vi.fn(),
  mockSignInSocial: vi.fn(),
}));

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
  }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/lib/auth-client", () => ({
  getApiBaseUrl: () => "http://localhost:3000",
  getRootDomain: () => "localhost",
  hasActiveSession: vi.fn().mockResolvedValue(false),
  authClient: {
    getLastUsedLoginMethod: mockGetLastUsedLoginMethod,
    signIn: {
      email: mockSignInEmail,
      magicLink: mockSignInMagicLink,
      emailOtp: mockSignInEmailOtp,
      social: mockSignInSocial,
    },
    emailOtp: {
      sendVerificationOtp: mockSendVerificationOtp,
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
      getAuthMethods: mockGetAuthMethods,
    },
  };
});

describe("@repo/web auth and portal components", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetLastUsedLoginMethod.mockReturnValue(null);
    mockGetAuthMethods.mockResolvedValue({
      emailPassword: true,
      magicLink: true,
      emailOtp: true,
      social: { google: false, github: false },
    });
  });

  it("renders AuthFrame with isolated session copy, login method tabs, and rememberMe toggle", async () => {
    render(
      <AuthFrame
        title="Sign in to acme"
        subtitle="Studio access"
        workspaceSlug="acme"
      >
        <SignInForm workspaceSlug="acme" />
      </AuthFrame>,
    );

    await waitFor(() => {
      expect(mockGetAuthMethods).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByText("Sign in to acme")).toBeTruthy();
    expect(screen.getAllByText(/Codec Studio/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole("tab", { name: /password/i })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /email otp/i })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /magic link/i })).toBeTruthy();
    expect(screen.getByLabelText("Work email")).toBeTruthy();
    expect(screen.getByLabelText("Password", { selector: "input" })).toBeTruthy();

    const rememberMe = screen.getByRole("checkbox", {
      name: /remember me on this device/i,
    });
    expect(rememberMe.getAttribute("data-state")).toBe("checked");
    fireEvent.click(rememberMe);
    expect(rememberMe.getAttribute("data-state")).toBe("unchecked");

    expect(
      screen.getByRole("button", { name: /^sign in$/i }),
    ).toBeTruthy();

    expect(screen.queryByRole("button", { name: /continue with google/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /continue with github/i })).toBeNull();
  });

  it("pre-selects last used login method, supports Magic Link + Email OTP flows, and conditionally renders configured OAuth providers", async () => {
    mockGetLastUsedLoginMethod.mockReturnValue("magic-link");
    mockGetAuthMethods.mockResolvedValue({
      emailPassword: true,
      magicLink: true,
      emailOtp: true,
      social: { google: true, github: false },
    });
    mockSignInMagicLink.mockResolvedValue({ data: { status: true }, error: null });
    mockSendVerificationOtp.mockResolvedValue({ data: { success: true }, error: null });

    render(<SignInForm workspaceSlug="acme" defaultEmail="aria@acme.studio" />);

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /send magic link/i }),
      ).toBeTruthy();
    });

    expect(screen.getByText("Last used")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /continue with google/i }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /continue with github/i }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /send magic link/i }));
    await waitFor(() => {
      expect(mockSignInMagicLink).toHaveBeenCalledWith({
        email: "aria@acme.studio",
        callbackURL: "http://localhost:3000/",
        errorCallbackURL:
          "http://localhost:3000/auth/link-expired?kind=magic-link&email=aria%40acme.studio",
      });
      expect(screen.getByText(/check your inbox/i)).toBeTruthy();
    });

    const otpTab = screen.getByRole("tab", { name: /email otp/i });
    fireEvent.mouseDown(otpTab);
    fireEvent.click(otpTab);

    const sendOtpBtn = await screen.findByRole("button", {
      name: /send 6-digit code/i,
    });
    fireEvent.click(sendOtpBtn);

    await waitFor(() => {
      expect(mockSendVerificationOtp).toHaveBeenCalledWith({
        email: "aria@acme.studio",
        type: "sign-in",
      });
      expect(
        screen.getByRole("button", { name: /verify & sign in/i }),
      ).toBeTruthy();
    });
  });

  it("renders ClientPortalShell completely isolated from internal studio routes", () => {
    render(
      <ClientPortalShell
        workspaceName="Acme Post"
        workspaceStatus="active"
        clientName="Northstar Brand"
        user={{ name: "Maya Client", email: "maya@northstar.com" }}
      >
        <div>Client deliverables feed</div>
      </ClientPortalShell>,
    );

    expect(screen.getByText("Acme Post")).toBeTruthy();
    expect(screen.getByText("Northstar Brand")).toBeTruthy();
    expect(screen.getByText("Client deliverables feed")).toBeTruthy();
    expect(screen.getByText("Client Reviewer")).toBeTruthy();
    expect(screen.queryByText(/Team & Access/i)).toBeNull();
    expect(screen.queryByText(/Platform Admin/i)).toBeNull();
  });
});
