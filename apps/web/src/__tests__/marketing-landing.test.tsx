import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MarketingLanding } from "@/components/marketing/marketing-landing";

function getLink(container: HTMLElement, href: string) {
  const el = container.querySelector<HTMLAnchorElement>(`a[href="${href}"]`);
  if (!el) throw new Error(`No link with href "${href}"`);
  return el;
}

describe("MarketingLanding", () => {
  it("shows the video-agency proposition and synthetic workflow without unsupported claims", () => {
    const { container } = render(<MarketingLanding />);

    expect(
      screen.getByRole("heading", {
        name: "Run your video-editing agency from brief to final delivery.",
      }),
    ).toBeTruthy();
    expect(screen.getByText("Sample project · synthetic data")).toBeTruthy();
    expect(
      container.querySelectorAll('a[href="/request-access"]').length,
    ).toBeGreaterThan(0);
    expect(screen.queryByRole("link", { name: /accept invitation/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /prepare demo request/i })).toBeNull();
    expect(screen.queryByText(/time tracking/i)).toBeNull();
    expect(screen.queryByText(/trusted by/i)).toBeNull();
  });

  it("renders the spec header navigation links", () => {
    const { container } = render(<MarketingLanding />);

    const headerLinks: Array<{ label: string; href: string }> = [
      { label: "Product", href: "#product" },
      { label: "Features", href: "#product" },
      { label: "Workflow", href: "#workflow" },
      { label: "For Agencies", href: "#access" },
      { label: "Pricing", href: "#plans" },
    ];

    for (const { label, href } of headerLinks) {
      const links = Array.from(
        container.querySelectorAll<HTMLAnchorElement>(`a[href="${href}"]`),
      );
      expect(
        links.some((link) => link.textContent === label),
      ).toBe(true);
    }

    expect(getLink(container, "/sign-in").textContent).toBe("Sign in");
    expect(
      Array.from(container.querySelectorAll('a[href="/request-access"]')).some(
        (link) => /get started/i.test(link.textContent ?? ""),
      ),
    ).toBe(true);
  });

  it("renders the spec footer links that resolve", () => {
    const { container } = render(<MarketingLanding />);
    const footer = screen.getByRole("contentinfo");

    const footerLinks: Array<{ label: string; href: string }> = [
      { label: "Product", href: "#product" },
      { label: "Features", href: "#product" },
      { label: "Pricing", href: "#plans" },
      { label: "Contact", href: "/contact" },
      { label: "Terms", href: "/terms" },
      { label: "Privacy", href: "/privacy" },
      { label: "Sign in", href: "/sign-in" },
    ];

    for (const { label, href } of footerLinks) {
      const links = Array.from(
        footer.querySelectorAll<HTMLAnchorElement>(`a[href="${href}"]`),
      );
      expect(
        links.some((link) => link.textContent === label),
      ).toBe(true);
    }
  });

  it("changes workflow, capability, role, and buying-route demonstrations", () => {
    render(<MarketingLanding />);

    const stageGroup = screen.getByRole("group", {
      name: "Explore the project stages",
    });
    fireEvent.click(within(stageGroup).getByRole("button", { name: /Brief/ }));
    expect(
      screen.getByText(
        "A brief, owner, due date, and deliverables start on the same project.",
      ),
    ).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: /Scripts and resources/i }),
    );
    expect(
      screen.getByRole("heading", {
        name: "Keep the thinking close to production.",
      }),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Client reviewer" }));
    expect(
      screen.getByRole("heading", {
        name: "Review the cut without the studio noise.",
      }),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Enterprise" }));
    expect(
      screen.getByRole("heading", { name: "Plan a broader rollout." }),
    ).toBeTruthy();
  });

  it("routes public signup to the access request flow without fake submission UI", () => {
    const { container } = render(<MarketingLanding />);

    const getStartedLinks = Array.from(
      container.querySelectorAll('a[href="/request-access"]'),
    ).filter((link) => /get started/i.test(link.textContent ?? ""));
    expect(getStartedLinks.length).toBeGreaterThan(0);
    expect(screen.getByText(/No public pricing or checkout is available/i)).toBeTruthy();
    expect(screen.queryByText(/No email has been sent/i)).toBeNull();
  });

  it("renders the final CTA section", () => {
    const { container } = render(<MarketingLanding />);

    expect(
      screen.getByRole("heading", {
        name: /Everything your video agency needs to deliver better work, together./,
      }),
    ).toBeTruthy();
    expect(
      Array.from(
        container.querySelectorAll('a[href="/request-access"]'),
      ).some((link) => /create your agency workspace/i.test(link.textContent ?? "")),
    ).toBe(true);
  });
});
