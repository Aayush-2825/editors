/** `Script` keeps its hairline under `Raw videos and assets` (fix/ui-chrome). */
import * as React from "react";
import { cleanup, screen } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SCRIPT_SECTION_ID } from "@/components/production/script-bridge";
import { ScriptSection } from "@/components/production/script-section";
import { renderWithTooltips } from "../render";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the Script section", () => {
  it("is itself the sibling of the section before it, so that `first:` leaves its divider alone", () => {
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    renderWithTooltips(
      <NuqsTestingAdapter>
        <div data-testid="page">
          <section />
          <ScriptSection projectId="p1" />
        </div>
      </NuqsTestingAdapter>,
    );
    const section = screen.getByRole("region", { name: "Script" });
    expect(section.parentElement).toBe(screen.getByTestId("page"));
    expect(section.id).toBe(SCRIPT_SECTION_ID);
    expect(section.className).toContain("border-t");
  });
});
