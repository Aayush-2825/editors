import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ThumbnailFrame, resolveThumbnailState } from "@/components/ui/thumbnail-frame";

afterEach(cleanup);

describe("resolveThumbnailState", () => {
  it("is ready only with a source and no load error", () => {
    expect(resolveThumbnailState({ src: "/a.jpg" })).toBe("ready");
    expect(resolveThumbnailState({ src: null })).toBe("missing");
    expect(resolveThumbnailState({ src: "" })).toBe("missing");
    expect(resolveThumbnailState({ src: "/a.jpg", errored: true })).toBe("missing");
  });

  it("lets an explicit server state win over the source", () => {
    expect(resolveThumbnailState({ src: "/a.jpg", state: "processing" })).toBe("processing");
    expect(resolveThumbnailState({ src: "/a.jpg", state: "failed" })).toBe("failed");
    expect(resolveThumbnailState({ state: "missing" })).toBe("missing");
  });
});

describe("ThumbnailFrame", () => {
  it("renders the image with empty alt text", () => {
    const { container } = render(<ThumbnailFrame src="/a.jpg" />);
    const img = container.querySelector("img");
    expect(img?.getAttribute("alt")).toBe("");
    expect(container.firstElementChild?.getAttribute("data-state")).toBe("ready");
  });

  it("shows Processing with no image", () => {
    const { container } = render(<ThumbnailFrame src="/a.jpg" state="processing" />);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("Processing")).toBeTruthy();
  });

  it("shows the film placeholder for failed and missing", () => {
    const failed = render(<ThumbnailFrame state="failed" />);
    expect(failed.container.querySelector("img")).toBeNull();
    expect(screen.getByText("Failed")).toBeTruthy();
    failed.unmount();
    const missing = render(<ThumbnailFrame />);
    expect(missing.container.firstElementChild?.getAttribute("data-state")).toBe("missing");
    expect(screen.getByText("No preview")).toBeTruthy();
  });

  it("falls back to missing when the image fails to load, never leaving alt text over black", () => {
    const { container } = render(<ThumbnailFrame src="/broken.jpg" />);
    fireEvent.error(container.querySelector("img") as HTMLImageElement);
    expect(container.querySelector("img")).toBeNull();
    expect(container.firstElementChild?.getAttribute("data-state")).toBe("missing");
  });

  it("badges the version top left and the timecode bottom right", () => {
    render(<ThumbnailFrame src="/a.jpg" version={2} timecodeMs={125_000} />);
    expect(screen.getByText("02:05")).toBeTruthy();
    expect(screen.getByText(/^v2/)).toBeTruthy();
  });
});
