/** Every page heading keeps one space under the top bar (fix/ui-chrome). */
import * as React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PageHeader } from "@/components/ui/page-header";

afterEach(cleanup);

describe("the space over a page header", () => {
  it("is the header's own, and its primary is a CTA high", () => {
    render(<PageHeader flat title="Scripts" primaryAction={{ label: "New script", onClick: () => {} }} />);
    expect(screen.getByRole("banner").className.split(/\s+/)).toContain("pt-4");
    const classes = screen.getByRole("button", { name: "New script" }).className.split(/\s+/);
    expect(classes).toEqual(expect.arrayContaining(["h-control-cta", "max-md:min-h-11"]));
  });

  it("is not added a second time by the column the header stands in", () => {
    const root = path.resolve(import.meta.dirname, "../../components");
    const doubled = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".tsx"))
      .filter((file) => /<div[^>]*\bpt-4\b[^>]*>\s*<PageHeader\s+flat/.test(readFileSync(path.join(root, file), "utf8")));
    expect(doubled).toEqual([]);
  });
});
