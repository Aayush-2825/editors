import * as React from "react";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  Button,
  Drawer,
  DrawerContent,
  DrawerTrigger,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  SidePanel,
} from "@/components/ui";
import { renderWithTooltips } from "../render";

beforeAll(() => {
  // Menus and tooltips measure themselves; jsdom has no ResizeObserver.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(cleanup);

function PanelHost({ children }: { children?: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Members</button>
      {open ? (
        <SidePanel title="Members" onClose={() => setOpen(false)}>
          {children ?? <button type="button">Add</button>}
        </SidePanel>
      ) : null}
    </>
  );
}

const openPanel = () => {
  const opener = screen.getByRole("button", { name: "Members" });
  opener.focus();
  fireEvent.click(opener);
  return opener;
};

describe("SidePanel", () => {
  it("is a named region with a heading, and the page stays usable beside it", () => {
    renderWithTooltips(<PanelHost />);
    openPanel();
    const panel = screen.getByRole("complementary", { name: "Members" });
    expect(screen.getByRole("heading", { name: "Members" })).toBeTruthy();
    expect(panel.getAttribute("aria-modal")).toBeNull();
    // Still reachable: nothing outside the panel is hidden or inert.
    expect(screen.getByRole("button", { name: "Members" })).toBeTruthy();
  });

  it("takes focus when it opens and gives it back on close", () => {
    renderWithTooltips(<PanelHost />);
    const opener = openPanel();
    expect(document.activeElement).toBe(screen.getByRole("complementary"));
    fireEvent.click(screen.getByRole("button", { name: "Close Members" }));
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("does not pull focus back when the person has moved on", () => {
    const { rerender } = renderWithTooltips(
      <>
        <button type="button">Other</button>
        <SidePanel title="Members" onClose={() => {}}>x</SidePanel>
      </>,
    );
    screen.getByRole("button", { name: "Other" }).focus();
    rerender(<button type="button">Other</button>);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("closes on Escape from inside", () => {
    renderWithTooltips(<PanelHost />);
    openPanel();
    fireEvent.keyDown(screen.getByRole("button", { name: "Add" }), { key: "Escape" });
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  it("stays open when Escape closes a menu inside it", async () => {
    renderWithTooltips(
      <PanelHost>
        <Menu>
          <MenuTrigger>Role</MenuTrigger>
          <MenuContent><MenuItem>Editor</MenuItem></MenuContent>
        </Menu>
      </PanelHost>,
    );
    openPanel();
    fireEvent.keyDown(screen.getByText("Role"), { key: "ArrowDown" });
    const item = await screen.findByRole("menuitem", { name: "Editor" });
    fireEvent.keyDown(item, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(screen.getByRole("complementary")).toBeTruthy();
  });

  it("is a hairline at the left edge, not a box", () => {
    renderWithTooltips(<PanelHost />);
    openPanel();
    const names = screen.getByRole("complementary").className.split(/\s+/);
    expect(names).toEqual(expect.arrayContaining(["border-l", "border-subtle"]));
    expect(names).not.toContain("border");
  });
});

describe("Drawer", () => {
  const drawer = (onOpenChange = vi.fn()) => (
    <Drawer onOpenChange={onOpenChange}>
      <DrawerTrigger asChild><Button flat>Details</Button></DrawerTrigger>
      <DrawerContent title="Details" description="About this video" footer={<Button flat>Save</Button>}>
        <input aria-label="Title" />
      </DrawerContent>
    </Drawer>
  );

  it("is a modal dialog with a name and a description", async () => {
    renderWithTooltips(drawer());
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    const dialog = await screen.findByRole("dialog", { name: "Details" });
    expect(document.getElementById(dialog.getAttribute("aria-describedby")!)?.textContent).toBe("About this video");
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    // The page behind is hidden from assistive technology.
    expect(screen.queryByRole("button", { name: "Details" })).toBeNull();
  });

  it("closes on Escape and gives focus back", async () => {
    renderWithTooltips(drawer());
    const trigger = screen.getByRole("button", { name: "Details" });
    trigger.focus();
    fireEvent.click(trigger);
    await screen.findByRole("dialog");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("closes from its button", async () => {
    renderWithTooltips(drawer());
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    fireEvent.click(await screen.findByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("works without a description and says nothing on the console", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    renderWithTooltips(<Drawer open><DrawerContent title="Details">x</DrawerContent></Drawer>);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.getAttribute("aria-describedby")).toBeNull();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
