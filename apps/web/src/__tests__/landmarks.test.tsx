/** Ways past the navigation, and regions that can be told apart (WCAG 1.3.1, 2.4.1). */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MarketingLanding } from "@/components/marketing/marketing-landing";
import { AppShell } from "@/components/shell/app-shell";
import { ClientPortalShell } from "@/components/shell/client-portal-shell";
import { GuestShell } from "@/components/shell/guest-shell";
import { PlatformShell } from "@/components/shell/platform-shell";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

afterEach(cleanup);

const user = { name: "Sofia", email: "sofia@example.test" };
const sidebar = { title: "Projects", name: "the project tree", content: <a href="/p">Tree</a> };

describe.each([
  ["staff", <AppShell key="s" brand="Studio" items={[]} pinKey="u1" sidebar={sidebar}>content</AppShell>],
  ["portal", <ClientPortalShell key="p" workspaceName="Studio" user={user}>content</ClientPortalShell>],
  ["guest", <GuestShell key="g" workspaceName="Studio">content</GuestShell>],
  ["platform", <PlatformShell key="a" user={user}>content</PlatformShell>],
  ["landing", <MarketingLanding key="l" />],
])("the %s page", (_name, page) => {
  it("starts with a link that leads the focus to its one main region", () => {
    const { container } = render(page);
    const first = container.querySelector<HTMLAnchorElement>("a[href], button, input, select, textarea, [tabindex='0']")!;
    expect(first.textContent).toBe("Skip to main content");
    const main = screen.getByRole("main");
    expect(first.getAttribute("href")).toBe(`#${main.id}`);
    expect(main.id).toBe("main-content");
    main.focus();
    expect(document.activeElement).toBe(main);
  });

  it("keeps its header outside the main region", () => {
    render(page);
    expect(screen.getByRole("main").querySelector("header, footer")).toBeNull();
    expect(screen.getByRole("banner")).toBeTruthy();
  });
});

describe("regions", () => {
  it("names the sidebar, and its buttons say whether it is open", () => {
    render(<AppShell brand="Studio" items={[]} pinKey="u1" sidebar={sidebar}>content</AppShell>);
    expect(within(screen.getByRole("complementary", { name: "Projects" })).getByText("Tree")).toBeTruthy();
    const hide = screen.getByRole("button", { name: "Hide the project tree" });
    expect(hide.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(hide);
    expect(screen.getByRole("button", { name: "Show the project tree" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("button", { name: "Open the project tree" }).getAttribute("aria-expanded")).toBe("false");
  });

  const src = path.resolve(import.meta.dirname, "..");
  const files = readdirSync(src, { recursive: true })
    .map(String)
    .filter((file) => file.endsWith(".tsx") && !file.includes("__tests__"));
  const openings = (tag: string) =>
    files.flatMap((file) =>
      [...readFileSync(path.join(src, file), "utf8").matchAll(new RegExp(`<${tag}\\b(?:[^<>]|=>|<[^>]*>)*?>`, "g"))].map(([text]) => ({ file, text })),
    );

  it("has a name on every aside", () => {
    const asides = openings("aside");
    expect(asides.length).toBeGreaterThan(5);
    expect(asides.filter(({ text }) => !/aria-label(ledby)?=/.test(text)).map(({ file }) => file)).toEqual([]);
  });

  it("has none on a div or a span without a role, where it is not read out", () => {
    const generic = [...openings("div"), ...openings("span")];
    expect(generic.filter(({ text }) => /aria-label(ledby)?=/.test(text) && !/role=/.test(text)).map(({ file }) => file)).toEqual([]);
  });
});
