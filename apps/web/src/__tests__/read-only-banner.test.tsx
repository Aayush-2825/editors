import * as React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReadOnlyBanner } from "@/components/ui/read-only-banner";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const published = () => document.documentElement.style.getPropertyValue("--banner-h");

describe("ReadOnlyBanner", () => {
  it("publishes its height while it is on screen", () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(37);
    const view = render(<ReadOnlyBanner message="Paused." />);
    expect(published()).toBe("37px");
    view.unmount();
    expect(published()).toBe("");
  });
});
