/** Where the focus goes when a dialog or a drawer that has no trigger of its own closes. */
import * as React from "react";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, expect, it } from "vitest";
import { ActionMenu, Button, Dialog, DialogContent, Drawer, DrawerContent, MenuItem } from "@/components/ui";
import { renderWithTooltips } from "../render";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.assign(Element.prototype, { hasPointerCapture: () => false, scrollIntoView: () => {} });
});
afterEach(cleanup);

function Page({ kind }: { kind: "dialog" | "drawer" }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button flat onClick={() => setOpen(true)}>
        Open
      </Button>
      <ActionMenu title="A001.mov">
        <MenuItem onSelect={() => setOpen(true)}>Move to…</MenuItem>
      </ActionMenu>
      {kind === "dialog" ? (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent flat title="Move">
            Text
          </DialogContent>
        </Dialog>
      ) : (
        <Drawer open={open} onOpenChange={setOpen}>
          <DrawerContent title="Move">Text</DrawerContent>
        </Drawer>
      )}
    </>
  );
}

async function closeIt() {
  const dialog = await screen.findByRole("dialog", { name: "Move" });
  await waitFor(() => expect(document.activeElement).toBe(dialog));
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

it.each(["dialog", "drawer"] as const)("a %s gives the focus back to the button that opened it", async (kind) => {
  renderWithTooltips(<Page kind={kind} />);
  const button = screen.getByRole("button", { name: "Open" });
  button.focus();
  fireEvent.click(button);
  await closeIt();
  await waitFor(() => expect(document.activeElement).toBe(button));
});

it.each(["dialog", "drawer"] as const)("a %s opened from a menu gives it back to the button of the menu", async (kind) => {
  renderWithTooltips(<Page kind={kind} />);
  const button = screen.getByRole("button", { name: "Actions for A001.mov" });
  button.focus();
  fireEvent.keyDown(button, { key: "Enter" });
  const item = await screen.findByRole("menuitem", { name: "Move to…" });
  item.focus();
  fireEvent.click(item);
  await closeIt();
  await waitFor(() => expect(document.activeElement).toBe(button));
});
