import * as React from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import AcceptInvitePage from "@/app/accept-invite/page";

const mocks = vi.hoisted(() => ({
  hasActiveSession: vi.fn(),
  signUp: vi.fn(),
  signIn: vi.fn(),
  sendVerificationEmail: vi.fn(),
  getInvitation: vi.fn(),
  getMe: vi.fn(),
  acceptInvitation: vi.fn(),
  recordConsent: vi.fn(),
  replace: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: mocks.replace, refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams("id=inv-1"),
}));

vi.mock("@/lib/tenant", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tenant")>()),
  resolveHostContext: () => ({ mode: "tenant", slug: "acme" }),
}));

vi.mock("@/lib/auth-client", () => ({
  hasActiveSession: mocks.hasActiveSession,
  authClient: {
    signUp: { email: mocks.signUp },
    signIn: { email: mocks.signIn },
    sendVerificationEmail: mocks.sendVerificationEmail,
  },
}));

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      getInvitation: mocks.getInvitation,
      getMe: mocks.getMe,
      acceptInvitation: mocks.acceptInvitation,
      recordConsent: mocks.recordConsent,
    },
  };
});

const email = "editor@acme.test";
const me = (emailVerified: boolean) => ({ user: { email, emailVerified } });
const CONSENT_NEEDED = "Please accept the privacy and data processing terms to join.";
const box = () => screen.getByRole("checkbox", { name: /i consent/i });
/** A press on the button that joins, once the box is ticked as a person would. */
const join = async (name: RegExp) => {
  const button = await screen.findByRole("button", { name });
  fireEvent.click(box());
  fireEvent.click(button);
};

describe("accept-invite email verification", () => {
  // The consent checkbox measures itself; jsdom has no ResizeObserver.
  beforeAll(() => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getInvitation.mockResolvedValue({
      invitation: {
        id: "inv-1",
        workspaceId: "ws-1",
        workspaceName: "Acme",
        workspaceSlug: "acme",
        email,
        role: "editor",
        status: "pending",
        isExpired: false,
      },
    });
    mocks.hasActiveSession.mockResolvedValue(true);
    mocks.getMe.mockResolvedValue(me(false));
    mocks.recordConsent.mockResolvedValue({});
    mocks.acceptInvitation.mockResolvedValue({
      role: "editor",
      workspaceName: "Acme",
      workspaceSlug: "acme",
    });
    mocks.sendVerificationEmail.mockResolvedValue({ error: null });
  });

  it("an invitation that is no longer open asks the invitee to have the studio resend it", async () => {
    const { ApiClientError } = await import("@/lib/api-client");
    mocks.getInvitation.mockRejectedValue(new ApiClientError(404, "INVITATION_NOT_FOUND", "Invitation not found."));
    render(<AcceptInvitePage />);
    expect(
      await screen.findByText(
        "This invitation link is no longer valid. Ask your studio to resend the invitation.",
      ),
    ).toBeTruthy();
  });

  it("asks an unverified invitee to verify, and resends a link back to the invite", async () => {
    render(<AcceptInvitePage />);

    fireEvent.click(
      await screen.findByRole("button", { name: /resend verification email/i }),
    );

    await waitFor(() => {
      expect(mocks.sendVerificationEmail).toHaveBeenCalledWith({
        email,
        callbackURL: "/accept-invite?id=inv-1",
      });
    });
    expect(screen.getByText("Verify your email to join")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /accept invitation/i })).toBeNull();
    expect(mocks.acceptInvitation).not.toHaveBeenCalled();
  });

  it("does not accept while the email is still unverified", async () => {
    render(<AcceptInvitePage />);

    await join(/i've verified my email/i);

    expect(await screen.findByText(/not verified yet/i)).toBeTruthy();
    expect(mocks.acceptInvitation).not.toHaveBeenCalled();
  });

  it("finishes joining once the invitee has verified", async () => {
    render(<AcceptInvitePage />);
    await screen.findByRole("button", { name: /i've verified my email/i });

    mocks.getMe.mockResolvedValue(me(true));
    await join(/i've verified my email/i);

    await waitFor(() => {
      expect(mocks.acceptInvitation).toHaveBeenCalledWith("inv-1", { granted: true, policyVersion: "2026-11" });
    });
  });

  const CONSENT = { granted: true, policyVersion: "2026-11" };

  it("sends the consent with the accept, in one call", async () => {
    mocks.getMe.mockResolvedValue(me(true));
    render(<AcceptInvitePage />);
    await join(/accept invitation/i);
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/"));
    expect(mocks.acceptInvitation).toHaveBeenCalledExactlyOnceWith("inv-1", CONSENT);
    expect(mocks.recordConsent).not.toHaveBeenCalled();
  });

  it("stays when the accept fails, says so, and the next press tries again", async () => {
    const { ApiClientError } = await import("@/lib/api-client");
    mocks.getMe.mockResolvedValue({ ...me(true), memberships: [] });
    mocks.acceptInvitation.mockRejectedValueOnce(new ApiClientError(500, "INTERNAL_ERROR", "server text"));
    render(<AcceptInvitePage />);
    await join(/accept invitation/i);
    expect(await screen.findByText("Action failed")).toBeTruthy();
    expect(screen.queryByText(/server text/i)).toBeNull();
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(mocks.recordConsent).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /accept invitation/i }));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/"));
    expect(mocks.acceptInvitation).toHaveBeenCalledTimes(2);
  });

  it("takes no consent down when the invitation was refused", async () => {
    const { ApiClientError } = await import("@/lib/api-client");
    mocks.getMe.mockResolvedValue({ ...me(true), memberships: [] });
    mocks.acceptInvitation.mockRejectedValue(new ApiClientError(409, "INVITATION_NOT_PENDING", "server text"));
    render(<AcceptInvitePage />);
    await join(/accept invitation/i);
    expect(await screen.findByText(/withdrawn or already used/i)).toBeTruthy();
    expect(mocks.recordConsent).not.toHaveBeenCalled();
  });

  // Already a member: this accept wrote nothing, so the consent is recorded on its own.
  describe("when somebody already in could not have the consent taken down", () => {
    const FAILED = "You are a member of Acme, but your consent was not recorded. Retry to go in.";
    const accept = async () => {
      const { ApiClientError } = await import("@/lib/api-client");
      mocks.getMe.mockResolvedValue({
        ...me(true),
        memberships: [{ workspaceId: "ws-1", workspaceSlug: "acme", workspaceName: "Acme", role: "editor" }],
      });
      mocks.acceptInvitation.mockRejectedValue(new ApiClientError(409, "ALREADY_WORKSPACE_MEMBER", "server text"));
      render(<AcceptInvitePage />);
      await join(/accept invitation/i);
    };

    it("asks once more by itself, and goes in when that worked", async () => {
      mocks.recordConsent.mockRejectedValueOnce(new Error("offline"));
      await accept();
      await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/"));
      expect(mocks.recordConsent).toHaveBeenCalledTimes(2);
      expect(screen.queryByText(FAILED)).toBeNull();
    });

    it("says so after the second failure and stays, and Retry goes in without joining twice", async () => {
      mocks.recordConsent.mockRejectedValue(new Error("server text"));
      await accept();
      expect((await screen.findByText(FAILED)).closest('[role="alert"]')).not.toBeNull();
      expect(mocks.recordConsent).toHaveBeenCalledTimes(2);
      expect(mocks.replace).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: /accept invitation/i })).toBeNull();
      // It would lead in without the consent.
      expect(screen.queryByRole("link", { name: /already accepted/i })).toBeNull();

      mocks.recordConsent.mockResolvedValue({});
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/"));
      expect(mocks.recordConsent).toHaveBeenCalledTimes(3);
      expect(mocks.acceptInvitation).toHaveBeenCalledTimes(1);
    });

    it("stays when Retry fails too", async () => {
      mocks.recordConsent.mockRejectedValue(new Error("server text"));
      await accept();
      fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
      await waitFor(() => expect(mocks.recordConsent).toHaveBeenCalledTimes(4));
      expect(await screen.findByText(FAILED)).toBeTruthy();
      expect(mocks.replace).not.toHaveBeenCalled();
    });
  });

  describe("a consent box that nobody touched", () => {
    /** The box is not ticked, says why it was refused and has the focus, and nothing was sent. */
    const expectRefused = async () => {
      expect((await screen.findByText(CONSENT_NEEDED)).getAttribute("role")).toBe("alert");
      expect(box().getAttribute("aria-checked")).toBe("false");
      expect(box().getAttribute("aria-invalid")).toBe("true");
      expect(document.getElementById(box().getAttribute("aria-describedby")!)?.textContent).toBe(CONSENT_NEEDED);
      expect(document.activeElement).toBe(box());
      for (const call of ["signIn", "signUp", "acceptInvitation", "recordConsent"] as const) expect(mocks[call], call).not.toHaveBeenCalled();
    };
    const signedOut = async () => {
      mocks.hasActiveSession.mockResolvedValue(false);
      render(<AcceptInvitePage />);
      await screen.findByLabelText("Full name");
    };

    it("joins nobody who is signed in, and lets go once it is ticked", async () => {
      mocks.getMe.mockResolvedValue(me(true));
      render(<AcceptInvitePage />);
      fireEvent.click(await screen.findByRole("button", { name: /accept invitation/i }));
      await expectRefused();
      await join(/accept invitation/i);
      expect(screen.queryByText(CONSENT_NEEDED)).toBeNull();
      await waitFor(() => expect(mocks.acceptInvitation).toHaveBeenCalledTimes(1));
    });

    it("does not go on after the email was verified", async () => {
      render(<AcceptInvitePage />);
      const done = await screen.findByRole("button", { name: /i've verified my email/i });
      mocks.getMe.mockResolvedValue(me(true));
      fireEvent.click(done);
      await expectRefused();
    });

    it("signs nobody in with an existing account, joins nothing and records nothing", async () => {
      mocks.signIn.mockResolvedValue({ data: {}, error: null });
      await signedOut();
      fireEvent.mouseDown(screen.getByRole("tab", { name: "Existing account" }), { button: 0 });
      fireEvent.change(await screen.findByLabelText("Password"), { target: { value: "a-long-test-password" } });
      mocks.hasActiveSession.mockResolvedValue(true);
      mocks.getMe.mockResolvedValue(me(true));
      fireEvent.click(screen.getByRole("button", { name: /sign in & accept/i }));
      await expectRefused();
      await join(/sign in & accept/i);
      await waitFor(() => expect(mocks.acceptInvitation).toHaveBeenCalledTimes(1));
      expect(mocks.signIn).toHaveBeenCalledTimes(1);
    });

    it("creates no account", async () => {
      await signedOut();
      fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "Alex" } });
      fireEvent.change(screen.getByLabelText("Create password"), { target: { value: "a-long-test-password" } });
      fireEvent.click(screen.getByRole("button", { name: /create account/i }));
      await expectRefused();
    });

    it("is said along with an empty field, which has the focus, and not in the other form", async () => {
      await signedOut();
      fireEvent.click(screen.getByRole("button", { name: /create account/i }));
      expect(await screen.findByText(CONSENT_NEEDED)).toBeTruthy();
      await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Full name")));
      fireEvent.mouseDown(screen.getByRole("tab", { name: "Existing account" }), { button: 0 });
      await screen.findByLabelText("Password");
      expect(screen.queryByText(CONSENT_NEEDED)).toBeNull();
    });
  });

  describe("when the API says the invitation was already acted on", () => {
    const member = (workspaceId: string) => ({
      user: { email, emailVerified: true },
      memberships: [{ id: "m-1", workspaceId, workspaceSlug: "acme", workspaceName: "Acme", role: "editor" }],
    });
    const verifiedInvitee = () => {
      mocks.getMe.mockResolvedValue({ user: { email, emailVerified: true }, memberships: [] });
    };
    const acceptRefused = async (code: string) => {
      const { ApiClientError } = await import("@/lib/api-client");
      mocks.acceptInvitation.mockRejectedValue(new ApiClientError(409, code, "server text that must not show"));
      render(<AcceptInvitePage />);
      await join(/accept invitation/i);
    };

    it("INVITATION_NOT_PENDING, and the caller is now a member: already joined, so they go in", async () => {
      verifiedInvitee();
      await acceptRefused("INVITATION_NOT_PENDING");
      mocks.getMe.mockResolvedValue(member("ws-1"));
      await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/"));
      expect(screen.queryByText(/withdrawn or already used/i)).toBeNull();
    });

    it("INVITATION_NOT_PENDING, and the caller is not a member: withdrawn or already used", async () => {
      verifiedInvitee();
      await acceptRefused("INVITATION_NOT_PENDING");
      expect(
        await screen.findByText("This invitation was withdrawn or already used. Ask your studio to send a new one."),
      ).toBeTruthy();
      expect(screen.queryByText(/server text/i)).toBeNull();
      expect(mocks.replace).not.toHaveBeenCalled();
    });

    it("INVITATION_NOT_PENDING, and the caller is a member of another workspace only: withdrawn or already used", async () => {
      verifiedInvitee();
      mocks.getMe.mockResolvedValue(member("ws-other"));
      await acceptRefused("INVITATION_NOT_PENDING");
      expect(await screen.findByText(/withdrawn or already used/i)).toBeTruthy();
      expect(mocks.replace).not.toHaveBeenCalled();
    });

    it("ALREADY_WORKSPACE_MEMBER: fixed copy, never the server's message", async () => {
      verifiedInvitee();
      mocks.getMe.mockResolvedValue({ user: { email, emailVerified: true }, memberships: [] });
      await acceptRefused("ALREADY_WORKSPACE_MEMBER");
      expect(await screen.findByText("This account is already a member of this workspace.")).toBeTruthy();
      expect(screen.queryByText(/server text/i)).toBeNull();
    });
  });

  const createAccount = async () => {
    fireEvent.change(await screen.findByLabelText("Full name"), {
      target: { value: "Alex" },
    });
    fireEvent.change(screen.getByLabelText("Create password"), {
      target: { value: "a-long-test-password" },
    });
    await join(/create account/i);
  };

  it("binds sign-up to the invitation and sends the invitee to their inbox", async () => {
    mocks.hasActiveSession.mockResolvedValue(false);
    mocks.signUp.mockResolvedValue({ data: { token: null }, error: null });
    render(<AcceptInvitePage />);
    await createAccount();

    expect(await screen.findByText("Check your inbox")).toBeTruthy();
    expect(mocks.signUp).toHaveBeenCalledWith(
      expect.objectContaining({
        email,
        invitationId: "inv-1",
        callbackURL: "/accept-invite?id=inv-1",
      }),
    );
    // Sign-up gives no session (A9), so nothing is asked of the API yet.
    expect(mocks.getMe).not.toHaveBeenCalled();
    expect(mocks.acceptInvitation).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /resend verification email/i }));
    await waitFor(() => {
      expect(mocks.sendVerificationEmail).toHaveBeenCalledWith({
        email,
        callbackURL: "/accept-invite?id=inv-1",
      });
    });
  });

  it("shows fixed copy, not the server's message, when sign-up is refused", async () => {
    mocks.hasActiveSession.mockResolvedValue(false);
    mocks.signUp.mockResolvedValue({
      error: { status: 403, code: "INVITE_REQUIRED", message: "server text that must not show" },
    });
    render(<AcceptInvitePage />);
    await createAccount();

    expect(await screen.findByText(/sign-up needs a valid invitation/i)).toBeTruthy();
    expect(screen.queryByText(/server text/i)).toBeNull();
  });

  it("tells a rate-limited invitee when to try again", async () => {
    mocks.hasActiveSession.mockResolvedValue(false);
    mocks.signUp.mockResolvedValue({
      error: { status: 429, code: "RATE_LIMITED", message: "Too many attempts." },
    });
    render(<AcceptInvitePage />);
    await createAccount();

    expect(await screen.findByText("Too many attempts. Try again in a few minutes.")).toBeTruthy();
  });
});
