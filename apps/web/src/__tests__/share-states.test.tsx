import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getShareView = vi.fn();

vi.mock("next/navigation", () => ({
  useParams: () => ({ token: "tok" }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/share/tok",
}));
vi.mock("@/lib/api-client", () => ({
  api: { getShareView: (...args: unknown[]) => getShareView(...args) },
  ApiClientError: class ApiClientError extends Error {},
  getApiBaseUrl: () => "http://api.test",
}));
vi.mock("@/components/video/video-review-player", () => ({ VideoReviewPlayer: () => null }));

import PublicShareReviewPage from "@/app/share/[token]/page";

beforeEach(() => {
  getShareView.mockReset();
});
afterEach(cleanup);

const insideGuestShell = (el: HTMLElement) => {
  expect(el.closest("[data-density='comfortable']"), "rendered outside GuestShell").not.toBeNull();
  expect(el.closest("main")).not.toBeNull();
};

describe("public share page states", () => {
  it("renders the loading state inside GuestShell", () => {
    getShareView.mockReturnValue(new Promise(() => undefined));
    const { container } = render(<PublicShareReviewPage />);
    const main = container.querySelector("main");
    expect(main, "loading state rendered without GuestShell").not.toBeNull();
    insideGuestShell(main as HTMLElement);
  });

  it("renders the error state inside GuestShell", async () => {
    getShareView.mockRejectedValue(new Error("nope"));
    render(<PublicShareReviewPage />);
    const message = await waitFor(() => screen.getByText("Share link is invalid or expired."));
    insideGuestShell(message);
  });
});
