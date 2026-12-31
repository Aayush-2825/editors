/** The thumb sits in the middle of its track: whole pixels, one on every side (fix/ui-chrome). */
import * as React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { Switch } from "@repo/ui";
import { afterEach, describe, expect, it } from "vitest";

afterEach(cleanup);

describe("Switch", () => {
  it("has a 20 by 36 track, a 16px thumb and 16px of travel", () => {
    render(<Switch aria-label="Consent" />);
    const track = screen.getByRole("switch", { name: "Consent" });
    expect(track.className.split(/\s+/)).toEqual(expect.arrayContaining(["h-5", "w-9", "border", "px-px", "items-center"]));
    const thumb = track.firstElementChild!;
    expect(thumb.className.split(/\s+/)).toEqual(expect.arrayContaining(["size-4", "data-[state=checked]:translate-x-4"]));
  });
});
