import * as React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Hairline, InlineLabel, InlineSelect, InlineText, OwnerStack, Section } from "@/components/ui";
import { renderWithTooltips } from "../render";

beforeAll(() => {
  // Tooltips measure themselves; jsdom has no ResizeObserver.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(cleanup);

const classes = (el: Element) => el.className.split(/\s+/);

describe("OwnerStack", () => {
  const asha = { memberId: "m1", name: "Asha Rao", role: "editor" };
  const ben = { memberId: "m2", name: "Ben Ode", role: "project_manager" };

  it("names each owner with the role in words, and where the ownership comes from", () => {
    renderWithTooltips(<OwnerStack owners={[asha, ben]} from="Day 1" />);
    expect(screen.getByRole("img", { name: "Asha Rao, Editor; Ben Ode, Project manager; from Day 1" })).toBeTruthy();
  });

  it("shows the same on keyboard focus", async () => {
    renderWithTooltips(<OwnerStack owners={[asha]} from="Day 1" />);
    const stack = screen.getByRole("img");
    expect(stack.tabIndex).toBe(0);
    fireEvent.focus(stack);
    expect((await screen.findByRole("tooltip")).textContent).toBe("Asha Rao, Editor; from Day 1");
  });

  it("never shows a field it was not asked for, such as an email", async () => {
    const leaky = { ...asha, email: "asha@studio.test" };
    const { container } = renderWithTooltips(<OwnerStack owners={[leaky]} />);
    fireEvent.focus(screen.getByRole("img"));
    await screen.findByRole("tooltip");
    expect(container.ownerDocument.body.innerHTML).not.toContain("asha@studio.test");
  });

  it("counts owners that are not named, without a name", () => {
    renderWithTooltips(<OwnerStack owners={[asha]} othersCount={2} />);
    expect(screen.getByRole("img", { name: "Asha Rao, Editor; 2 others" }).textContent).toBe("A+2");
    cleanup();
    renderWithTooltips(<OwnerStack owners={[]} othersCount={1} />);
    expect(screen.getByRole("img", { name: "1 other" })).toBeTruthy();
  });

  it("draws at most four and counts the rest, but names them all", () => {
    const people = ["Ada", "Bo", "Cy", "Di", "Ed", "Flo"].map((name) => ({ name, role: "editor" }));
    renderWithTooltips(<OwnerStack owners={people} />);
    const stack = screen.getByRole("img");
    expect(stack.textContent).toBe("ABCD+2");
    expect(stack.getAttribute("aria-label")).toContain("Flo, Editor");
  });

  it("draws 18px initials in text of at least 12px", () => {
    renderWithTooltips(<OwnerStack owners={[asha]} />);
    expect(classes(screen.getByText("A"))).toEqual(expect.arrayContaining(["size-4.5", "text-caption"]));
  });

  it("is a button with a 44px touch target when it can be changed", () => {
    const onPress = vi.fn();
    renderWithTooltips(<OwnerStack owners={[asha]} onPress={onPress} />);
    const button = screen.getByRole("button", { name: "Change owners: Asha Rao, Editor" });
    expect(classes(button)).toEqual(expect.arrayContaining(["pointer-coarse:min-h-11", "pointer-coarse:min-w-11"]));
    fireEvent.click(button);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("is nothing without owners", () => {
    const { container } = renderWithTooltips(<OwnerStack owners={[]} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("InlineSelect", () => {
  const options = [
    { value: "active", label: "Active" },
    { value: "archived", label: "Archived" },
  ] as const;

  it("is a named select that reads as text, with a caret that is always shown", () => {
    const onChange = vi.fn();
    const { container } = renderWithTooltips(
      <InlineSelect label="Status" value="active" options={options} onChange={onChange} />,
    );
    const select = screen.getByRole<HTMLSelectElement>("combobox", { name: "Status" });
    expect(select.selectedOptions[0]!.text).toBe("Active");
    expect(select.className).not.toMatch(/(^|\s)border/);
    // In a crowded row, and inside its edge, it keeps 44px to touch.
    expect(classes(select.parentElement!)).toEqual(expect.arrayContaining(["min-w-12", "pointer-coarse:min-h-12"]));
    expect(container.querySelector("svg")!.getAttribute("class")).not.toMatch(/opacity-0|hidden|invisible/);
    fireEvent.change(select, { target: { value: "archived" } });
    expect(onChange.mock.calls).toEqual([["archived"]]);
  });

  it("shows an unset or unknown value as such, and never as the first option", () => {
    const { rerender } = renderWithTooltips(
      <InlineSelect label="Editor" value={null} options={options} onChange={vi.fn()} placeholder="Nobody" />,
    );
    const shown = () => screen.getByRole<HTMLSelectElement>("combobox").selectedOptions[0]!.text;
    expect(shown()).toBe("Nobody");
    rerender(<InlineSelect<string> label="Editor" value="gone" options={options} onChange={vi.fn()} />);
    expect(shown()).toBe("Not set");
  });

  it("is blocked with a reason, and still says its value", async () => {
    renderWithTooltips(
      <InlineSelect label="Status" value="active" options={options} onChange={vi.fn()} disabledReason="Read only" />,
    );
    expect(screen.queryByRole("combobox")).toBeNull();
    const button = screen.getByRole("button", { name: "Status: Active" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.focus(button);
    expect((await screen.findByRole("tooltip")).textContent).toBe("Read only");
  });
});

describe("InlineSelect with a mark", () => {
  const options = [
    { value: "review", label: "In review", status: "attention" },
    { value: "approved", label: "Approved", status: "success" },
  ] as const;
  const shown = (container: Element) => container.querySelector("[data-inline-value]")!;

  it("shows a status as icon, word and caret, in the colour of the status", () => {
    const { container } = renderWithTooltips(<InlineSelect label="Status" value="review" options={options} onChange={vi.fn()} />);
    expect(shown(container).querySelectorAll("svg")).toHaveLength(2);
    expect(shown(container).textContent).toBe("In review");
    expect(shown(container).getAttribute("aria-hidden")).toBe("true");
    expect(container.innerHTML).toContain("text-status-attention-fg");
  });

  it("shows a person as an initial and the name", () => {
    const { container } = renderWithTooltips(
      <InlineSelect label="Editor" person value="a" options={[{ value: "a", label: "Asha Rao" }]} onChange={vi.fn()} />,
    );
    expect(shown(container).textContent).toBe("AAsha Rao");
  });

  it("has a 2px hairline on hover and focus, and draws the focus ring of the select it covers", () => {
    const { container } = renderWithTooltips(<InlineSelect label="Status" value="review" options={options} onChange={vi.fn()} />);
    expect(classes(container.firstElementChild!)).toEqual(
      expect.arrayContaining([
        "rounded-control",
        "border",
        "border-transparent",
        "hover:border-control",
        "has-focus-visible:border-control",
        "has-focus-visible:outline-2",
      ]),
    );
  });

  it("keeps the mark when it is blocked", () => {
    const { container } = renderWithTooltips(
      <InlineSelect label="Status" value="review" options={options} onChange={vi.fn()} disabledReason="Read only" />,
    );
    expect(screen.getByRole("button", { name: "Status: In review" })).toBeTruthy();
    expect(container.innerHTML).toContain("text-status-attention-fg");
  });
});

describe("InlineLabel", () => {
  it("is plain text with its field read out, and no control", () => {
    const { container } = render(<InlineLabel label="Client" icon={<svg />} text="Acme" />);
    expect(container.textContent).toBe("Client: Acme");
    expect(screen.getByText("Client:").className).toContain("sr-only");
    expect(container.querySelector("button, select, a, [tabindex]")).toBeNull();
    expect(container.innerHTML).not.toMatch(/\b(bg-|border|rounded)/);
  });

  it("shows a person with the same initial as the select", () => {
    render(<InlineLabel label="Editor" person text="Asha Rao" />);
    expect(screen.getByText("A").getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByText("Asha Rao")).toBeTruthy();
  });
});

describe("InlineText", () => {
  const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Name" });
  const type = (value: string) => fireEvent.change(field(), { target: { value } });

  it("reads as text with an underline that is always there", () => {
    renderWithTooltips(<InlineText label="Name" value="Reels" onCommit={vi.fn()} />);
    expect(field().value).toBe("Reels");
    expect(classes(field())).toEqual(expect.arrayContaining(["border-b", "border-control"]));
    expect(field().className).not.toMatch(/(^|\s)(border(-[xytlr])?|rounded\S*)(\s|$)/);
  });

  it("commits once on Enter, trimmed, and not again on blur", async () => {
    const onCommit = vi.fn(() => Promise.resolve());
    renderWithTooltips(<InlineText label="Name" value="Reels" onCommit={onCommit} />);
    type("  Shorts ");
    fireEvent.keyDown(field(), { key: "Enter" });
    fireEvent.blur(field());
    expect(onCommit.mock.calls).toEqual([["Shorts"]]);
    await act(async () => {});
  });

  it("commits on blur", () => {
    const onCommit = vi.fn();
    renderWithTooltips(<InlineText label="Name" value="Reels" onCommit={onCommit} />);
    type("Shorts");
    fireEvent.blur(field());
    expect(onCommit.mock.calls).toEqual([["Shorts"]]);
  });

  it("commits nothing when unchanged or empty, and puts the name back", () => {
    const onCommit = vi.fn();
    renderWithTooltips(<InlineText label="Name" value="Reels" onCommit={onCommit} />);
    fireEvent.keyDown(field(), { key: "Enter" });
    type("   ");
    fireEvent.blur(field());
    expect(onCommit).not.toHaveBeenCalled();
    expect(field().value).toBe("Reels");
  });

  it("takes the change back on Escape, and only then uses the key up", () => {
    const onCommit = vi.fn();
    renderWithTooltips(<InlineText label="Name" value="Reels" onCommit={onCommit} />);
    type("Shorts");
    expect(fireEvent.keyDown(field(), { key: "Escape" })).toBe(false);
    expect(field().value).toBe("Reels");
    // Nothing to take back: the panel around it may close.
    expect(fireEvent.keyDown(field(), { key: "Escape" })).toBe(true);
    fireEvent.blur(field());
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("does not commit the Enter that ends a composition", () => {
    const onCommit = vi.fn();
    renderWithTooltips(<InlineText label="Name" value="Reels" onCommit={onCommit} />);
    type("編集");
    fireEvent.keyDown(field(), { key: "Enter", isComposing: true });
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("keeps the new text while saving, and shows the old one if it was refused", async () => {
    let settle = () => {};
    const onCommit = () => new Promise<void>((resolve) => (settle = resolve));
    renderWithTooltips(<InlineText label="Name" value="Reels" onCommit={onCommit} />);
    type("Shorts");
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(field().value).toBe("Shorts");
    expect(field().readOnly).toBe(true);
    await act(async () => settle());
    // The value above it did not change: the caller refused, and said why.
    expect(field().value).toBe("Reels");
    expect(field().readOnly).toBe(false);
  });

  it("puts the old text back when the save is rejected, and lets no error escape", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    renderWithTooltips(<InlineText label="Name" value="Reels" onCommit={() => Promise.reject(new Error("no"))} />);
    type("Shorts");
    fireEvent.keyDown(field(), { key: "Enter" });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    process.off("unhandledRejection", unhandled);
    expect(field().value).toBe("Reels");
    expect(field().readOnly).toBe(false);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it("follows a value that changes from outside", () => {
    const { rerender } = renderWithTooltips(<InlineText label="Name" value="Reels" onCommit={vi.fn()} />);
    rerender(<InlineText label="Name" value="Shorts" onCommit={vi.fn()} />);
    expect(field().value).toBe("Shorts");
  });
});

describe("Section", () => {
  it("is a region named by its title, with its count and one action", () => {
    render(
      <Section title="Raw videos" count={3} action={{ label: "Upload", onClick: vi.fn() }}>
        <p>Rows</p>
      </Section>,
    );
    const region = screen.getByRole("region", { name: "Raw videos" });
    expect(region.textContent).toContain("Rows");
    expect(screen.getByRole("button", { name: "Upload" })).toBeTruthy();
  });

  it("has no padding, line or fill, and with `divided` one hairline above, but not on the first", () => {
    render(
      <>
        <Section title="Edited">x</Section>
        <Section title="Script" divided>x</Section>
      </>,
    );
    expect(screen.getByRole("region", { name: "Edited" }).className).not.toMatch(/\b(p[xytblr]?-|border|bg-|rounded|shadow)/);
    expect(classes(screen.getByRole("region", { name: "Script" }))).toEqual(
      expect.arrayContaining(["border-t", "border-subtle", "first:border-t-0"]),
    );
  });
});

describe("Hairline", () => {
  it("is silent as decoration, and a separator when it separates content", () => {
    const { container } = render(<Hairline />);
    expect(screen.queryByRole("separator")).toBeNull();
    expect(classes(container.firstElementChild!)).toEqual(expect.arrayContaining(["h-px", "bg-subtle"]));
    cleanup();
    render(<Hairline orientation="vertical" separates />);
    const line = screen.getByRole("separator");
    expect(line.getAttribute("aria-orientation")).toBe("vertical");
    expect(classes(line)).toContain("w-px");
  });
});
