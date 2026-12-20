import * as React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(cleanup);

describe("Input and Label", () => {
  it("names the input by its label and passes attributes and the ref through", () => {
    const ref = React.createRef<HTMLInputElement>();
    render(
      <>
        <Label htmlFor="code">Code</Label>
        <Input ref={ref} id="code" autoComplete="one-time-code" aria-invalid />
      </>,
    );
    const input = screen.getByLabelText("Code");
    expect(input).toBe(ref.current);
    expect(input.getAttribute("type")).toBe("text");
    expect(input.getAttribute("autocomplete")).toBe("one-time-code");
    expect(input.getAttribute("aria-invalid")).toBe("true");
  });
});

describe("Checkbox", () => {
  it("toggles by its label and reports the new value", () => {
    const onCheckedChange = vi.fn();
    render(
      <>
        <Checkbox id="agree" onCheckedChange={onCheckedChange} />
        <Label htmlFor="agree">Agree</Label>
      </>,
    );
    fireEvent.click(screen.getByText("Agree"));
    expect(onCheckedChange).toHaveBeenCalledWith(true);
    expect(screen.getByRole("checkbox", { name: "Agree" }).getAttribute("data-state")).toBe("checked");
  });
});
