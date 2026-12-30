import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TonalPanel } from "@/components/ui/tonal-panel";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const classes = (text: string) => screen.getByText(text).className.split(" ");

describe("TonalPanel", () => {
  it("is a tone, a hairline and 4px on the page, and says nothing", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<TonalPanel>one</TonalPanel>);
    expect(classes("one")).toEqual(expect.arrayContaining(["border", "border-subtle", "bg-surface", "rounded-panel"]));
    expect(classes("one").join(" ")).not.toMatch(/shadow|blur/);
    expect(errors).not.toHaveBeenCalled();
  });

  it("is the object tone and 2px on a board, with an accent edge when chosen", () => {
    render(
      <TonalPanel tone="object" selected>
        two
      </TonalPanel>,
    );
    expect(classes("two")).toEqual(expect.arrayContaining(["bg-object", "rounded-control", "border-accent-text"]));
  });

  it("says so when one stands in another", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const Elsewhere = () => <TonalPanel>inner</TonalPanel>;
    render(
      <TonalPanel>
        <Elsewhere />
      </TonalPanel>,
    );
    expect(errors).toHaveBeenCalledWith(expect.stringContaining("one level deep"));
  });
});
