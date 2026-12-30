import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PageFrame } from "@/components/ui/page-frame";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const classes = (element: Element) => element.className.split(" ");
const frame = () => screen.getByText("page");

describe("PageFrame (DESIGN_SYSTEM 4.4)", () => {
  it.each([
    ["reading", ["mx-auto", "max-w-reading"]],
    ["workspace", ["w-full", "flex-col"]],
    ["studio", ["h-full", "min-h-0", "overflow-hidden"]],
    ["dashboard", ["mx-auto", "max-w-dashboard", "grid-cols-1", "lg:grid-cols-2", "wide:grid-cols-3"]],
  ] as const)("%s sets its width", (variant, expected) => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<PageFrame variant={variant}>page</PageFrame>);
    expect(classes(frame())).toEqual(expect.arrayContaining([...expected]));
    expect(errors).not.toHaveBeenCalled();
  });

  it("keeps Billing's five parts, three and two", () => {
    render(
      <PageFrame variant="dashboard" split>
        page
      </PageFrame>,
    );
    expect(classes(frame())).toEqual(expect.arrayContaining(["xl:grid-cols-5", "max-w-dashboard"]));
    expect(classes(frame())).not.toContain("wide:grid-cols-3");
  });

  it("docks the rail of a studio and puts it under a reading page on a narrow screen", () => {
    const { container } = render(
      <PageFrame variant="studio" rail="notes">
        page
      </PageFrame>,
    );
    expect(classes(container.querySelector("[data-frame-rail]")!)).toEqual(expect.arrayContaining(["w-studio-rail", "border-l"]));
    cleanup();
    const reading = render(
      <PageFrame variant="reading" rail="notes">
        page
      </PageFrame>,
    );
    expect(classes(reading.container.querySelector("[data-frame-rail]")!)).toContain("max-lg:w-full");
  });
});
