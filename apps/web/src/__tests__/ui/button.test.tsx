import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "@/components/ui/button";
import { renderWithTooltips } from "../render";

afterEach(cleanup);

describe("Button", () => {
  it("does not let callers override aria-disabled, aria-busy or type", () => {
    renderWithTooltips(
      <Button loading aria-disabled={false} aria-busy={false} {...({ type: "submit" } as object)}>
        Save
      </Button>,
    );
    const button = screen.getByRole("button");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("aria-busy")).toBe("true");
  });

  it("keeps type=button by default and takes an explicit type", () => {
    renderWithTooltips(<Button>Plain</Button>);
    expect(screen.getByRole("button").getAttribute("type")).toBe("button");
    cleanup();
    renderWithTooltips(<Button type="submit">Send</Button>);
    expect(screen.getByRole("button").getAttribute("type")).toBe("submit");
  });

  it("does not call onClick while blocked", () => {
    const onClick = vi.fn();
    renderWithTooltips(<Button inert onClick={onClick}>Save</Button>);
    fireEvent.click(screen.getByRole("button"));
    expect(onClick).not.toHaveBeenCalled();
  });

  it("is not marked disabled when nothing blocks it, even if a caller asks", () => {
    renderWithTooltips(<Button aria-disabled>Save</Button>);
    expect(screen.getByRole("button").getAttribute("aria-disabled")).toBeNull();
  });
});
