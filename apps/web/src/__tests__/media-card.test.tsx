import { cleanup, render, screen } from "@testing-library/react";
import type { ResolvedReference } from "@repo/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MediaCard } from "@/components/scripts/media-card";

let answer: ResolvedReference;
vi.mock("@/components/scripts/references", () => ({ useResolve: () => () => answer, useRetry: () => () => undefined }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: vi.fn() }) }));

afterEach(cleanup);

describe("a reference the script card does not draw", () => {
  it.each<ResolvedReference>([
    { available: true, kind: "storyboard_frame", view: { id: "f", storyboardId: "b", projectId: "p", shotNumber: "1A", caption: "Door opens", imageUrl: null } },
    { available: true, kind: "comment", view: { id: "c", plainText: "Tighten this", authorName: "Sam" } },
  ])("says a $kind is not available, and nothing of it", (item) => {
    answer = item;
    const { container } = render(<MediaCard reference={{ kind: item.available ? item.kind : "script", id: "x" }} />);
    expect(screen.getByText("Not available")).toBeTruthy();
    expect(container.textContent).toBe("Not available");
    expect(screen.queryByRole("link")).toBeNull();
  });
});
