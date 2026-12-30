import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  NAV_FLAGS,
  NAV_REGISTRY,
  NEW_MENU,
  visibleNavEntries,
  visibleNewEntries,
  type NavEntry,
} from "@/lib/nav-registry";

const appDir = path.resolve(import.meta.dirname, "../../app");

function routeFile(href: string): string {
  const clean = href.split(/[?#]/)[0] ?? href;
  const file = path.join(clean === "/" ? "" : clean, "page.tsx");
  // A folder in brackets, such as `(tree)`, is not part of the address.
  const page = readdirSync(appDir, { recursive: true, encoding: "utf8" }).find(
    (name) => path.join("/", name.replace(/(^|[\\/])\([^)]+\)(?=[\\/])/g, "")) === path.join("/", file),
  );
  return path.join(appDir, page ?? file);
}

const PLACEHOLDER = /coming soon|soon|todo|tbd|lorem/i;

/** Every string field of an entry, nested ones included, that looks like placeholder copy. */
function placeholderFields(entry: unknown, prefix = ""): string[] {
  if (typeof entry === "string") return PLACEHOLDER.test(entry) ? [prefix] : [];
  if (entry && typeof entry === "object") {
    return Object.entries(entry).flatMap(([key, value]) =>
      placeholderFields(value, prefix ? `${prefix}.${key}` : key),
    );
  }
  return [];
}

describe("nav registry", () => {
  it("has entries", () => {
    expect(NAV_REGISTRY.length).toBeGreaterThan(0);
  });

  it.each(NAV_REGISTRY.map((e) => [e.id, e] as const))(
    "%s has a route, a role filter and a flag",
    (_id, entry: NavEntry) => {
      expect(entry.href.startsWith("/")).toBe(true);
      expect(entry.roles.length).toBeGreaterThan(0);
      expect(Object.keys(NAV_FLAGS)).toContain(entry.flag);
      expect(entry.label.trim().length).toBeGreaterThan(0);
    },
  );

  it("points every enabled entry at a page that exists", () => {
    for (const entry of NAV_REGISTRY) {
      if (!NAV_FLAGS[entry.flag]) continue;
      expect(existsSync(routeFile(entry.href)), `${entry.id} -> ${entry.href}`).toBe(
        true,
      );
    }
  });

  it("keeps entries whose route does not exist behind a disabled flag", () => {
    for (const entry of NAV_REGISTRY) {
      if (existsSync(routeFile(entry.href))) continue;
      expect(NAV_FLAGS[entry.flag], `${entry.id} must be flagged off`).toBe(false);
    }
  });

  it("has unique ids and hrefs and no placeholder copy", () => {
    const ids = NAV_REGISTRY.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    const hrefs = NAV_REGISTRY.map((e) => e.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    for (const entry of NAV_REGISTRY) {
      expect(placeholderFields(entry), entry.id).toEqual([]);
    }
    for (const entry of NEW_MENU) {
      expect(placeholderFields(entry), entry.id).toEqual([]);
    }
  });

  it("catches placeholder copy in any field, shortcut included", () => {
    const base = NAV_REGISTRY[0] as NavEntry;
    expect(placeholderFields({ ...base, shortcut: "Coming soon" })).toEqual(["shortcut"]);
    expect(placeholderFields({ ...base, label: "TODO" })).toEqual(["label"]);
    expect(placeholderFields(base)).toEqual([]);
  });

  it.each(["agency_owner", "project_manager", "editor", "scriptwriter"] as const)(
    "offers Scripts and Chat to %s, whose pages serve them",
    (role) => {
      const ids = visibleNavEntries(role, { actions: null, flags: { ...NAV_FLAGS } }).map((e) => e.id);
      expect(ids).toEqual(expect.arrayContaining(["scripts", "chat"]));
    },
  );

  it.each(["client_reviewer", "platform_admin"] as const)("offers %s neither", (role) => {
    const ids = visibleNavEntries(role, { actions: null, flags: { ...NAV_FLAGS } }).map((e) => e.id);
    expect(ids).not.toContain("scripts");
    expect(ids).not.toContain("chat");
  });

  it("hides Payouts from scriptwriters and platform admins", () => {
    const all = { actions: null, flags: { ...NAV_FLAGS } };
    const ids = (role: Parameters<typeof visibleNavEntries>[0]) =>
      visibleNavEntries(role, all).map((e) => e.id);
    expect(ids("editor")).toContain("payouts");
    expect(ids("agency_owner")).toContain("payouts");
    expect(ids("scriptwriter")).not.toContain("payouts");
    expect(ids("platform_admin")).not.toContain("payouts");
  });

  it("puts Home first for everyone who works here, and Team only before who runs it", () => {
    const actions = ["view_studio", "view_team"];
    const seen = (role: Parameters<typeof visibleNavEntries>[0], allowed = actions) =>
      visibleNavEntries(role, { actions: allowed, flags: { ...NAV_FLAGS } }).map(({ id, href }) => `${id} ${href}`);
    for (const role of ["agency_owner", "project_manager", "editor", "scriptwriter"] as const) {
      expect(seen(role)[0], role).toBe("home /");
    }
    expect(seen("client_reviewer")).toEqual([]);
    expect(seen("agency_owner")).toContain("team /team");
    expect(seen("project_manager")).toContain("team /team");
    expect(seen("project_manager", ["view_studio"])).not.toContain("team /team");
    expect(seen("editor")).not.toContain("team /team");
    expect(seen("scriptwriter")).not.toContain("team /team");
  });

  it("shows Billing to owners only", () => {
    const all = { actions: null, flags: { ...NAV_FLAGS } };
    const ids = (role: Parameters<typeof visibleNavEntries>[0]) =>
      visibleNavEntries(role, all).map((e) => e.id);
    expect(ids("agency_owner")).toContain("billing");
    expect(ids("project_manager")).not.toContain("billing");
    expect(ids("editor")).not.toContain("billing");
  });

  it("drops entries whose flag is off and entries the server does not allow", () => {
    const off = { actions: null, flags: { ...NAV_FLAGS, inbox: false } };
    expect(visibleNavEntries("agency_owner", off).map((e) => e.id)).not.toContain(
      "inbox",
    );
    const denied = { actions: [], flags: { ...NAV_FLAGS } };
    const ids = visibleNavEntries("agency_owner", denied).map((e) => e.id);
    expect(ids).not.toContain("team");
    expect(ids).not.toContain("billing");
    expect(ids).toContain("home");
  });

  it("offers + New entries only for actions the server allows, on pages that exist", () => {
    for (const entry of NEW_MENU) {
      expect(existsSync(routeFile(entry.href)), entry.id).toBe(true);
    }
    expect(visibleNewEntries([])).toEqual([]);
    expect(visibleNewEntries(["manage_projects"]).map((e) => e.id)).toEqual(["project"]);
  });
});
