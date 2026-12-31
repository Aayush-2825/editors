/** The search dialog is not empty before one types, and its corners are the panel's (fix/ui-chrome). */
import * as React from "react";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SearchDialog } from "@/components/ui/search-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { renderWithTooltips } from "../render";

afterEach(cleanup);

describe("SearchDialog", () => {
  it("offers the reader's own pages and says how to search", () => {
    renderWithTooltips(
      <ToastProvider>
        <SearchDialog open onOpenChange={vi.fn()} workspaceName="Acme" jumpLinks={[{ label: "Projects", href: "/projects" }]} />
      </ToastProvider>,
    );
    const dialog = screen.getByRole("dialog", { name: "Search Acme" });
    expect(dialog.className.split(/\s+/)).toContain("rounded-panel");
    expect(screen.getByRole("link", { name: "Projects" }).getAttribute("href")).toBe("/projects");
    expect(dialog.textContent).toContain("press Enter");
    for (const control of [screen.getByRole("textbox", { name: "Search Acme" }), screen.getByRole("button", { name: "Search" })]) {
      expect(control.className.split(/\s+/)).toEqual(expect.arrayContaining(["rounded-control", "h-control-cta", "max-md:h-11"]));
    }
  });
});
