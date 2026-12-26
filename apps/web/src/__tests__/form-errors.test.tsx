/**
 * A form that is not complete says so when it is sent (WCAG 3.3.1): the reason stands under its
 * field, the field names it, and takes the focus. Nothing goes to the server.
 */
import * as React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import AcceptInvitePage from "@/app/accept-invite/page";
import ForgotPasswordPage from "@/app/forgot-password/page";
import RequestAccessPage from "@/app/request-access/page";
import VerifyEmailPage from "@/app/verify-email/page";
import LinkExpiredPage from "@/app/auth/link-expired/page";
import { SignInForm } from "@/components/auth/sign-in-form";
import { GuestFrame } from "@/components/guest/guest-frame";
import { GuestReview } from "@/components/guest/guest-review";
import { EntryDialog } from "@/components/guest/guest-entry";
import { InviteDialog } from "@/components/team/invite-dialog";
import { ShareDialog } from "@/components/share/share-dialog";
import { ApiClientError, type ShareViewResponse } from "@/lib/api-client";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  params: new URLSearchParams(),
  sent: vi.fn(),
  api: {
    getShareView: vi.fn(), createGuestSession: vi.fn(), createInvitation: vi.fn(), createShareLink: vi.fn(), listProjectVideos: vi.fn(),
    listProjectFolders: vi.fn(), submitAccessRequest: vi.fn(), getInvitation: vi.fn(), getAuthMethods: vi.fn(),
  },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => mocks.params,
}));
vi.mock("@/lib/auth-client", () => ({
  hasActiveSession: async () => false,
  getApiBaseUrl: () => "",
  authClient: {
    getSession: async () => ({ data: null, error: null }),
    getLastUsedLoginMethod: () => null,
    signIn: { email: mocks.sent, emailOtp: mocks.sent, magicLink: mocks.sent, social: mocks.sent },
    emailOtp: { sendVerificationOtp: mocks.sent },
    sendVerificationEmail: mocks.sent,
    requestPasswordReset: mocks.sent,
    signUp: { email: mocks.sent },
  },
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks.api } };
});
vi.mock("@/components/ui/toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/toast")>()),
  useToast: () => ({ push: vi.fn() }),
}));

const { api } = mocks;
const QUESTION = "Enter an email address, like name@example.com.";
const wrap = (page: React.ReactNode) => renderWithTooltips(<React.Suspense>{page}</React.Suspense>);
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = async (name: string | RegExp) => {
  const button = await screen.findByRole("button", { name });
  // What a mouse, Enter and a screen reader's click all come to; a button that is off does nothing.
  await act(async () => void fireEvent.click(button));
};
/** The field is marked, and what it is described by has the reason in it. */
const refused = (label: string | RegExp, reason: string) => {
  // A tab of the same name is not the field.
  const field = screen.getByLabelText(label, { selector: "input, select, textarea, [role=checkbox]" });
  expect(field.getAttribute("aria-invalid")).toBe("true");
  const said = (field.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent);
  expect(said).toContain(reason);
};
const accepted = (label: string | RegExp) => expect(screen.getByLabelText(label).getAttribute("aria-invalid")).not.toBe("true");
const hasFocus = (label: string | RegExp) => expect(document.activeElement).toBe(screen.getByLabelText(label));

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
beforeEach(() => {
  vi.resetAllMocks();
  mocks.params = new URLSearchParams();
  mocks.sent.mockResolvedValue({ data: {}, error: null });
  api.getAuthMethods.mockResolvedValue({ emailPassword: true, magicLink: true, emailOtp: true, social: { google: false, github: false } });
  api.listProjectVideos.mockResolvedValue({ assets: [], nextCursor: null });
  api.listProjectFolders.mockResolvedValue({ folders: [] });
});
afterEach(cleanup);

const SHARE = {
  workspaceName: "Studio", scope: "video", mode: "review", requiresPasscode: false, requiresGuestEntry: true, guest: null,
  deliverables: [], versions: [], comments: [], nextCursor: null, canComment: true, canDecide: true, workspaceStatus: "active",
} as unknown as ShareViewResponse;

describe("a guest", () => {
  it("is told what is missing before the first comment, and it stops being said when it is there", async () => {
    api.getShareView.mockResolvedValue(SHARE);
    wrap(<GuestFrame token="t"><EntryDialog onClose={() => {}} /></GuestFrame>);
    await screen.findByLabelText("Your name");
    accepted("Your name");
    await press("Continue");
    refused("Your name", "Enter your name.");
    refused("Your email", QUESTION);
    hasFocus("Your name");
    type("Your name", "Gale");
    accepted("Your name");
    type("Your email", "gale@");
    await press("Continue");
    hasFocus("Your email");
    expect(api.createGuestSession).not.toHaveBeenCalled();
    type("Your email", "gale@x.test");
    await press("Continue");
    expect(api.createGuestSession).toHaveBeenCalledTimes(1);
  });

  it("is told by the passcode's field that it is missing, and then that it is wrong", async () => {
    api.getShareView.mockResolvedValue({ ...SHARE, requiresPasscode: true });
    wrap(<GuestFrame token="t"><GuestReview /></GuestFrame>);
    await press("Open the review");
    refused("Passcode", "Enter the passcode.");
    type("Your name", "Gale");
    type("Your email", "gale@x.test");
    type("Passcode", "nope");
    api.createGuestSession.mockRejectedValue(new ApiClientError(401, "INVALID_PASSCODE", "server words"));
    await press("Open the review");
    refused("Passcode", "That passcode is not right.");
    hasFocus("Passcode");
    type("Passcode", "nope2");
    accepted("Passcode");
    // Not the passcode's fault: the form says it, and no field is marked.
    api.createGuestSession.mockRejectedValue(new TypeError("Failed to fetch"));
    await press("Open the review");
    expect(screen.getByRole("alert").textContent).toBe("Could not open the review. Try again.");
    accepted("Passcode");
  });
});

describe("a share link", () => {
  it("is not made with a short passcode or a day that has passed, and says which", async () => {
    wrap(<ShareDialog target={{ kind: "video", projectId: "p", assetId: "a", name: "Teaser" }} onClose={() => {}} />);
    type("Passcode (optional)", "abc");
    type("Last day (optional)", "2020-01-01");
    await press("Create link");
    refused("Passcode (optional)", "Use at least 4 characters for the passcode.");
    refused("Last day (optional)", "Choose today or a later day.");
    hasFocus("Passcode (optional)");
    expect(api.createShareLink).not.toHaveBeenCalled();
  });

  it("says that a project has no video to show", async () => {
    wrap(<ShareDialog target={{ kind: "project", projectId: "p" }} onClose={() => {}} />);
    await act(async () => {});
    await press("Create link");
    refused("Video", "This project has no videos yet. Share a group instead, or upload one first.");
    expect(api.createShareLink).not.toHaveBeenCalled();
  });
});

it("an invitation asks for an address, and for the client of a client reviewer", async () => {
  wrap(<InviteDialog clients={{ items: [], truncated: false }} canGrantPrivileged={false} onSent={() => {}} onClose={() => {}} />);
  await press("Send invitation");
  refused("Email", QUESTION);
  hasFocus("Email");
  type("Email", "c@x.test");
  type("Role", "client_reviewer");
  await press("Send invitation");
  refused("Client", "Choose the client this person reviews for.");
  expect(api.createInvitation).not.toHaveBeenCalled();
});

describe("the auth pages", () => {
  it("sign in: the email and the password", async () => {
    render(<SignInForm />);
    await press("Sign in");
    refused("Work email", QUESTION);
    refused("Password", "Enter your password.");
    hasFocus("Work email");
    expect(mocks.sent).not.toHaveBeenCalled();
  });

  it("sign in: the emailed code, and a wrong one", async () => {
    render(<SignInForm />);
    fireEvent.mouseDown(await screen.findByRole("tab", { name: /Email OTP/ }));
    await press("Send 6-digit code");
    refused("Work email", QUESTION);
    type("Work email", "maya@x.test");
    await press("Send 6-digit code");
    type("6-digit code", "12");
    await press(/Verify & sign in/);
    refused("6-digit code", "Enter the 6 digits from the email.");
    expect(mocks.sent).toHaveBeenCalledTimes(1);
    type("6-digit code", "123456");
    accepted("6-digit code");
    mocks.sent.mockResolvedValue({ data: null, error: { status: 400, code: "INVALID_OTP" } });
    await press(/Verify & sign in/);
    const field = screen.getByLabelText("6-digit code");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")).toContain("signin-error");
    expect(document.getElementById("signin-error")!.textContent).toContain("Sign-in error");
  });

  it.each([
    ["forgot password", ForgotPasswordPage, "", "Account email", /Send reset link/],
    ["verify email", VerifyEmailPage, "", "Account email", /Resend verification email|Send a new link/],
    ["an expired link", LinkExpiredPage, "", "Work email", "Send a new link"],
  ])("%s: the address", async (_name, Page, search, label, button) => {
    mocks.params = new URLSearchParams(search);
    wrap(<Page />);
    await press(button);
    refused(label, QUESTION);
    hasFocus(label);
    expect(mocks.sent).not.toHaveBeenCalled();
  });

  it("request access: each field for itself", async () => {
    wrap(<RequestAccessPage />);
    await press("Request access");
    refused("Your name", "Enter your name.");
    refused("Work email", QUESTION);
    refused("Agency name", "Enter the name of your agency.");
    hasFocus("Your name");
    expect(api.submitAccessRequest).not.toHaveBeenCalled();
  });

  it("accept an invitation: its id, then the name and the password", async () => {
    wrap(<AcceptInvitePage />);
    await press("Look up invitation");
    refused("Invitation ID", "Enter the invitation ID from your email.");
    api.getInvitation.mockResolvedValue({
      invitation: { id: "i1", email: "maya@x.test", role: "editor", status: "pending", isExpired: false, workspaceName: "Studio" },
    });
    type("Invitation ID", "i1");
    await press("Look up invitation");
    await press(/Create account & join/);
    refused("Full name", "Enter your full name.");
    refused("Create password", "Use a password of at least 12 characters.");
    hasFocus("Full name");
    type("Full name", "Maya");
    type("Create password", "a-long-test-password");
    fireEvent.click(screen.getByRole("checkbox"));
    await press(/Create account & join/);
    refused(/I consent/, "Action failedPlease accept the privacy and data processing terms to join.");
    expect(mocks.sent).not.toHaveBeenCalled();
  });
});

it("a dialog that has no `check` is sent as before", async () => {
  // `ready` still holds back what is plain to see, such as an empty name.
  const { FormDialog } = await import("@/components/ui/form-dialog");
  const send = vi.fn();
  wrap(<FormDialog title="T" submitLabel="Go" ready={false} onSubmit={send} onClose={() => {}} />);
  await press("Go");
  expect(send).not.toHaveBeenCalled();
  expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Go" }).getAttribute("aria-disabled")).toBe("true");
});
