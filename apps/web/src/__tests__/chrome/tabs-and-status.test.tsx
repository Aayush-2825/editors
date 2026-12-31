/** One tab look everywhere, and status marks that hold still (fix/ui-chrome). */
import * as React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CodecIcon, type CodecIconName } from "@/components/icons/codec-icons";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { TAB_LOOK } from "@/components/ui/tab-look";
import { UnderlineTabs, UnderlineTabsList, UnderlineTabsTrigger } from "@/components/ui/underline-tabs";

afterEach(cleanup);
const has = (element: Element) => {
  const classes = element.className.split(/\s+/);
  for (const name of TAB_LOOK.split(/\s+/)) expect(classes).toContain(name);
};

describe("tabs", () => {
  it("look the same as a segmented control and as underline tabs", () => {
    render(
      <>
        <SegmentedControl aria-label="View" options={[{ value: "a", label: "Ideas" }, { value: "b", label: "List" }]} value="a" onChange={() => {}} />
        <UnderlineTabs value="mine">
          <UnderlineTabsList aria-label="Projects">
            <UnderlineTabsTrigger value="clients">Clients</UnderlineTabsTrigger>
          </UnderlineTabsList>
        </UnderlineTabs>
      </>,
    );
    has(screen.getByRole("radio", { name: "List" }));
    has(screen.getByRole("tab", { name: "Clients" }));
  });
});

describe("status marks", () => {
  it.each<CodecIconName>(["status-progress", "status-done", "status-waiting", "status-overdue", "status-confirming", "status-draft"])(
    "%s does not move or turn under the pointer",
    (name) => {
      const { container } = render(<CodecIcon name={name} />);
      expect(container.innerHTML).not.toContain("poke:");
    },
  );
});
