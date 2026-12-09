import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MarketingLanding } from "@/components/marketing/marketing-landing";

describe("MarketingLanding", () => {
  it("shows the video-agency proposition and synthetic workflow without unsupported claims", () => {
    render(<MarketingLanding />);

    expect(
      screen.getByRole("heading", {
        name: "One project. Every decision, in context.",
      }),
    ).toBeTruthy();
    expect(screen.getByText("Sample project · synthetic data")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: /request access/i }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("link", { name: "Accept invitation" })).toHaveLength(2);
    expect(screen.queryByRole("button", { name: /prepare demo request/i })).toBeNull();
    expect(screen.queryByText(/time tracking/i)).toBeNull();
    expect(screen.queryByText(/trusted by/i)).toBeNull();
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
    render(<MarketingLanding />);

    const accessLinks = screen.getAllByRole("link", { name: /request access/i });
    expect(accessLinks.every((link) => link.getAttribute("href") === "/request-access")).toBe(true);
    expect(screen.getByRole("link", { name: "Accept an invitation" })).toBeTruthy();
    expect(screen.getByText(/No public pricing or checkout is available/i)).toBeTruthy();
    expect(screen.queryByText(/No email has been sent/i)).toBeNull();
  });
});
