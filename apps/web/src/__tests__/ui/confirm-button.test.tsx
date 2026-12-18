import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmButton, CONFIRM_WINDOW_MS } from "@/components/ui/confirm-button";
import { TooltipProvider } from "@/components/ui/tooltip";

function setup(onConfirm = vi.fn()) {
  render(
    <TooltipProvider>
      <ConfirmButton label="Approve" confirmLabel="Confirm approval" onConfirm={onConfirm} />
    </TooltipProvider>,
  );
  return { onConfirm, button: () => screen.getByRole("button") };
}

describe("ConfirmButton", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("uses a four second window", () => {
    expect(CONFIRM_WINDOW_MS).toBe(4000);
  });

  it("morphs on the first press without confirming and announces it", () => {
    const { onConfirm, button } = setup();
    fireEvent.click(button());
    expect(button().textContent).toBe("Confirm approval");
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toContain("Confirm approval");
  });

  it("confirms on the second press inside the window", () => {
    const { onConfirm, button } = setup();
    fireEvent.click(button());
    act(() => vi.advanceTimersByTime(3_999));
    fireEvent.click(button());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(button().textContent).toBe("Approve");
  });

  it("reverts after four seconds and then needs two presses again", () => {
    const { onConfirm, button } = setup();
    fireEvent.click(button());
    act(() => vi.advanceTimersByTime(4_000));
    expect(button().textContent).toBe("Approve");
    fireEvent.click(button());
    expect(onConfirm).not.toHaveBeenCalled();
    expect(button().textContent).toBe("Confirm approval");
  });

  it("reverts on Escape", () => {
    const { onConfirm, button } = setup();
    fireEvent.click(button());
    fireEvent.keyDown(button(), { key: "Escape" });
    expect(button().textContent).toBe("Approve");
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("reverts on blur", () => {
    const { onConfirm, button } = setup();
    fireEvent.click(button());
    fireEvent.blur(button());
    expect(button().textContent).toBe("Approve");
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("stays idle when a reason blocks it", () => {
    const onConfirm = vi.fn();
    render(
      <TooltipProvider>
        <ConfirmButton
          label="Approve"
          confirmLabel="Confirm approval"
          onConfirm={onConfirm}
          disabledReason="This version has been superseded."
        />
      </TooltipProvider>,
    );
    const button = screen.getByRole("button");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    fireEvent.click(button);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("calls the caller's onBlur and onKeyDown as well as the internal ones", () => {
    const onBlur = vi.fn();
    const onKeyDown = vi.fn();
    render(
      <TooltipProvider>
        <ConfirmButton
          label="Approve"
          confirmLabel="Confirm approval"
          onConfirm={vi.fn()}
          onBlur={onBlur}
          onKeyDown={onKeyDown}
        />
      </TooltipProvider>,
    );
    const button = screen.getByRole("button");
    fireEvent.click(button);
    expect(button.textContent).toBe("Confirm approval");
    fireEvent.keyDown(button, { key: "Escape" });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect(button.textContent).toBe("Approve");
    fireEvent.click(button);
    fireEvent.blur(button);
    expect(onBlur).toHaveBeenCalledTimes(1);
    expect(button.textContent).toBe("Approve");
  });
});
