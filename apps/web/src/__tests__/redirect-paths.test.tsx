/** `?redirect=` comes from whoever wrote the link: it may name a page here, never another host. */
import * as React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import LinkExpiredPage from "@/app/auth/link-expired/page";
import { SignInForm } from "@/components/auth/sign-in-form";

const mocks = vi.hoisted(() => ({ params: new URLSearchParams(), push: vi.fn(), signIn: vi.fn(), magicLink: vi.fn(), getAuthMethods: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => mocks.params,
}));
vi.mock("@/lib/tenant", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tenant")>()),
  resolveHostContext: () => ({ mode: "tenant", slug: "acme" }),
}));
vi.mock("@/lib/auth-client", () => ({
  hasActiveSession: vi.fn().mockResolvedValue(false),
  authClient: { getLastUsedLoginMethod: () => null, signIn: { email: mocks.signIn, magicLink: mocks.magicLink } },
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, getAuthMethods: mocks.getAuthMethods } };
});

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
beforeEach(() => {
  vi.clearAllMocks();
  mocks.getAuthMethods.mockResolvedValue({ emailPassword: true, magicLink: true, emailOtp: true, social: { google: false, github: false } });
  mocks.signIn.mockResolvedValue({ data: {}, error: null });
  mocks.magicLink.mockResolvedValue({ error: null });
});
afterEach(cleanup);

const ELSEWHERE = ["/\\evil.com", "\\evil.com", "/%5cevil.com", "//evil.com", "https://evil.com", "/\t/evil.com"];

const signedInTo = async (redirectTo: string) => {
  render(<SignInForm workspaceSlug="acme" redirectTo={redirectTo} />);
  fireEvent.change(screen.getByLabelText("Work email", { selector: "input" }), { target: { value: "maya@acme.test" } });
  fireEvent.change(screen.getByLabelText("Password", { selector: "input" }), { target: { value: "a-long-test-password" } });
  fireEvent.click(screen.getByRole("button", { name: /^sign in$/i }));
  await waitFor(() => expect(mocks.push).toHaveBeenCalledOnce());
  return mocks.push.mock.calls[0]![0];
};
const newLinkFor = async (redirect: string) => {
  mocks.params = new URLSearchParams({ email: "maya@acme.test", redirect });
  const { container } = render(<LinkExpiredPage />);
  await waitFor(() => expect(container.querySelector("form")).toBeTruthy());
  fireEvent.submit(container.querySelector("form")!);
  await waitFor(() => expect(mocks.magicLink).toHaveBeenCalledOnce());
  const { callbackURL, errorCallbackURL } = mocks.magicLink.mock.calls[0]![0] as { callbackURL: string; errorCallbackURL: string };
  return { callbackURL, again: new URL(errorCallbackURL).searchParams.get("redirect") };
};

describe("where somebody goes after signing in", () => {
  it.each(ELSEWHERE)("is the first page for %j", async (redirect) => {
    expect(await signedInTo(redirect)).toBe("/");
  });
  it("is the page they came from", async () => {
    expect(await signedInTo("/projects/p1/videos/v1?t=12#c3")).toBe("/projects/p1/videos/v1?t=12#c3");
  });
});

describe("where a new sign-in link leads", () => {
  it.each(ELSEWHERE)("is the first page for %j", async (redirect) => {
    expect(await newLinkFor(redirect)).toEqual({ callbackURL: `${window.location.origin}/`, again: null });
  });
  it("is the page they came from", async () => {
    expect(await newLinkFor("/portal?tab=open")).toEqual({ callbackURL: `${window.location.origin}/portal?tab=open`, again: "/portal?tab=open" });
  });
});
