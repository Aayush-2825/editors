import * as React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContextPanel } from "@/components/shell/context-panel";
import { TooltipProvider } from "@/components/ui/tooltip";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const windowOf = (px: number) =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: px >= Number(/min-width: (\d+)px/.exec(query)?.[1] ?? 0),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));

/** As on Tasks: a row opens it, and what is in it can close it. */
function Page() {
  const [open, setOpen] = React.useState(false);
  return (
    <TooltipProvider>
      <button onClick={() => setOpen(true)}>Row</button>
      {open ? (
        <ContextPanel title="Details">
          <button onClick={() => setOpen(false)}>Done</button>
        </ContextPanel>
      ) : null}
    </TooltipProvider>
  );
}
const press = (name: string) => {
  const button = screen.getByRole("button", { name });
  button.focus();
  fireEvent.click(button);
};
const focused = () => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent;

describe("over the page, below 1280px", () => {
  it("is a dialog: the focus goes in, and back to what opened it", async () => {
    windowOf(1024);
    render(<Page />);
    press("Row");
    const dialog = screen.getByRole("dialog", { name: "Details" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(focused()).toBe("Row"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("gives the focus back also when its content closes it", async () => {
    windowOf(1024);
    render(<Page />);
    press("Row");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(focused()).toBe("Row"));
  });
});

describe("beside the page", () => {
  it("is a region that takes no focus, and its two buttons hand it to each other", () => {
    windowOf(1440);
    render(<Page />);
    press("Row");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("complementary", { name: "Details" })).toBeTruthy();
    expect(focused()).toBe("Row");
    expect(screen.getByRole("button", { name: "Collapse Details" }).getAttribute("aria-expanded")).toBe("true");
    press("Collapse Details");
    expect(focused()).toBe("Open Details");
    expect(document.activeElement!.getAttribute("aria-expanded")).toBe("false");
    press("Open Details");
    expect(focused()).toBe("Collapse Details");
  });

  it("gives the focus back when it goes away with the focus in it", () => {
    windowOf(1440);
    render(<Page />);
    press("Row");
    press("Done");
    expect(focused()).toBe("Row");
  });
});
