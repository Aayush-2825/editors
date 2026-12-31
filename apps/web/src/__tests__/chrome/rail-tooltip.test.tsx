/** Rail tooltips are the name alone: the `G H` chords have no key handler (fix/ui-chrome). */
import * as React from "react";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "@/components/shell/app-shell";
import { NAV_REGISTRY } from "@/lib/nav-registry";
import type { ShellNavItem } from "@/components/shell/types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/" }));
afterEach(cleanup);

const ITEMS: ShellNavItem[] = NAV_REGISTRY.map((entry) => ({
  id: entry.id,
  label: entry.label,
  shortLabel: entry.shortLabel,
  href: entry.href,
  icon: entry.icon,
  active: entry.id === "home",
  section: entry.section,
}));
const open = (name: string) => {
  render(<AppShell brand="Starship" items={ITEMS} pinKey="u1">content</AppShell>);
  act(() => within(screen.getByRole("navigation", { name: "Primary" })).getByRole("link", { name }).focus());
  return document.querySelector<HTMLElement>("[data-side]")!;
};

describe("rail tooltips", () => {
  it("promises no shortcut: no entry of the list has one", () => {
    expect(NAV_REGISTRY.filter((entry) => "shortcut" in entry)).toEqual([]);
  });

  it("opens the first one below its icon, clear of the page's heading, and lets the pointer through", () => {
    const tip = open("Home");
    expect(tip.textContent).toBe("Home");
    expect(tip.querySelector("kbd")).toBeNull();
    expect(tip.getAttribute("data-side")).toBe("bottom");
    expect(tip.className).toContain("pointer-events-none");
  });

  it("opens the others beside the rail", () => {
    expect(open("Inbox").getAttribute("data-side")).toBe("right");
  });
});
