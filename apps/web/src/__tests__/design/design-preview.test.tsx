import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DesignPreview } from "@/components/design/design-preview";
import { STATUS_NAMES } from "@/components/ui";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("/design preview", () => {
  it("lists every primitive section and every status", () => {
    render(<DesignPreview />);
    for (const heading of [
      "Button",
      "ConfirmButton",
      "StatusBadge",
      "Tabs and SegmentedControl",
      "Card and Well (concentric radii)",
      "DataTable",
      "ThumbnailFrame",
      "Timecode and VersionChip",
      "Tooltip, Toast and Dialog",
      "EmptyState, Skeleton and ReadOnlyBanner",
      "Avatar and AvatarStack",
    ]) {
      expect(screen.getByRole("heading", { name: heading })).toBeTruthy();
    }
    expect(STATUS_NAMES).toHaveLength(6);
    // One tinted and one solid badge per status, plus the raised-surface row.
    expect(document.querySelectorAll("[data-status]").length).toBeGreaterThanOrEqual(STATUS_NAMES.length * 3);
  });

  it("is a 404 in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.doMock("next/navigation", () => ({
      notFound: () => {
        throw new Error("NEXT_NOT_FOUND");
      },
    }));
    const { default: Page } = await import("@/app/design/page");
    expect(() => Page()).toThrow("NEXT_NOT_FOUND");
    vi.doUnmock("next/navigation");
  });
});
