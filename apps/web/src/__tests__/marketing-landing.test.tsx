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
    expect(screen.getAllByRole("link", { name: /request a demo/i })).toHaveLength(2);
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

  it("prepares a demo request draft without claiming it was sent", () => {
    render(<MarketingLanding />);

    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Avery Example" },
    });
    fireEvent.change(screen.getByLabelText("Work email"), {
      target: { value: "avery@example.test" },
    });
    fireEvent.change(screen.getByLabelText("Agency"), {
      target: { value: "North Coast Studio" },
    });
    fireEvent.change(screen.getByLabelText("Buying route"), {
      target: { value: "enterprise" },
    });
    const submitButton = screen.getByRole("button", {
      name: /prepare demo request/i,
    });
    const form = submitButton.closest("form");
    if (!form) throw new Error("Demo request form is missing.");
    fireEvent.submit(form);

    expect(
      screen.getByText(/Codec Studio demo request[\s\S]*Buying route: Enterprise/),
    ).toBeTruthy();
    expect(screen.getByText(/No email has been sent/i)).toBeTruthy();
  });
});
