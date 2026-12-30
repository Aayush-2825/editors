import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CODEC_ART_NAMES, CodecArt } from "@/components/icons/codec-art";
import { CODEC_ICON_NAMES, CodecIcon } from "@/components/icons/codec-icons";

afterEach(cleanup);

const MOVES = /(?:^|:)-?(?:translate-[xy]-|rotate-\d|scale(?:-[xy])?-\d|skew-[xy]-|animate-)/;

/** Every class of every part of a drawing. */
const classes = (svg: Element) => [svg, ...svg.querySelectorAll("*")].flatMap((el) => (el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean));

function check(svg: Element) {
  expect(svg.getAttribute("aria-hidden")).toBe("true");
  // Movement answers to pointing and keyboard focus only, and only where motion is welcome:
  // what is merely current (`lit`) takes its colour and stands still.
  expect(classes(svg).filter((name) => MOVES.test(name) && !name.startsWith("motion-safe:poke:"))).toEqual([]);
  // A part with a fill class keeps it: a utility mistaken for a fill would leave it black.
  for (const part of svg.querySelectorAll("path, rect, circle, ellipse")) {
    const painted = part.closest("[class*='fill-']") ?? part.getAttribute("fill");
    expect(painted, part.outerHTML).toBeTruthy();
  }
  // No float noise in the geometry.
  expect(svg.innerHTML).not.toMatch(/\d\.\d{4,}/);
}
import { NAV_ICONS } from "@/components/shell/nav-icons";
import { NAV_REGISTRY } from "@/lib/nav-registry";

describe("codec drawings", () => {
  it.each(CODEC_ICON_NAMES)("icon %s", (name) => {
    const { container } = render(<CodecIcon name={name} />);
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("viewBox")).toBe("0 0 24 24");
    check(svg);
  });

  it.each(CODEC_ART_NAMES)("art %s", (name) => {
    const { container } = render(<CodecArt name={name} />);
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("viewBox")).toBe("0 0 160 110");
    check(svg);
  });

  it("draws no videos yet unlike a folder that holds film", () => {
    const empty = render(<CodecArt name="empty-videos" />).container.innerHTML;
    const full = render(<CodecArt name="folder-film" />).container.innerHTML;
    expect(empty).not.toBe(full);
    expect(empty).not.toContain('data-glyph="film-folder"');
  });
});

describe("the app's registries", () => {
  it.each(NAV_REGISTRY.map((entry) => [entry.id, entry.icon] as const))("the %s entry resolves to a drawn icon", (_id, icon) => {
    expect(CODEC_ICON_NAMES).toContain(NAV_ICONS[icon]);
  });

  it.each(["security", "notifications", "storage", "audit", "deleted", "workspaces", "access-requests", "client"] as const)("%s is drawn", (name) => {
    expect(CODEC_ICON_NAMES).toContain(name);
  });
});
