/** The current `Projects` entry shows its amber sheet at rest, standing upright (fix/ui-chrome). */
import * as React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CodecIcon } from "@/components/icons/codec-icons";

afterEach(cleanup);

describe("the projects icon", () => {
  it("has a sheet that stands well clear of the front flap", () => {
    const { container } = render(<CodecIcon name="projects" />);
    const sheet = container.querySelector("rect")!;
    expect(sheet.getAttribute("class")).toContain("lit:fill-folder-page");
    // The flap starts at y=10: at least 4.5 of the 24 units of sheet show above it.
    expect(10 - Number(sheet.getAttribute("y"))).toBeGreaterThanOrEqual(4.5);
    // Movement stays `poke:` only, so what is current stands upright.
    expect(container.innerHTML).not.toMatch(/lit:(-?translate|-?rotate|scale)/);
  });
});
