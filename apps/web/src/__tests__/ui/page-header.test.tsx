import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PageHeader, type PageHeaderProps } from "@/components/ui/page-header";
import { TooltipProvider } from "@/components/ui/tooltip";

afterEach(cleanup);

const wrap = (props: PageHeaderProps) =>
  render(
    <TooltipProvider>
      <PageHeader {...props} />
    </TooltipProvider>,
  );

describe("PageHeader", () => {
  it("renders the title as the page heading", () => {
    wrap({ title: "Spring launch" });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Spring launch");
  });

  it("renders one primary action and any number of secondary ones", () => {
    wrap({
      title: "Spring launch",
      primaryAction: { label: "Upload version", onClick: () => undefined },
      secondaryActions: [
        { label: "Share", onClick: () => undefined },
        { label: "Filter", onClick: () => undefined },
      ],
    });
    expect(screen.getAllByRole("button")).toHaveLength(3);
  });

  it("allows at most one primaryAction at the type level", () => {
    wrap({
      title: "x",
      primaryAction: { label: "A" },
    });
    wrap({
      title: "x",
      // @ts-expect-error a list of primary actions is not accepted
      primaryAction: [{ label: "A" }, { label: "B" }],
    });
    wrap({
      title: "x",
      // @ts-expect-error a bare element is not an action either
      primaryAction: <button type="button">A</button>,
    });
  });

  it("shows a reason instead of firing a blocked primary action", () => {
    wrap({
      title: "x",
      primaryAction: { label: "Request review", disabledReason: "The workspace is read-only." },
    });
    expect(screen.getByRole("button", { name: "Request review" }).getAttribute("aria-disabled")).toBe("true");
  });
});
