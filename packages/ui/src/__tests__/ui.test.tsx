import * as React from "react";
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { HomeIcon, ShieldCheckIcon, UsersIcon } from "lucide-react";
import { WORKSPACE_ROLES } from "@repo/shared";
import {
  Button,
  Card,
  InputOTP,
  RoleBadge,
  StatusBadge,
  StudioShell,
  cn,
} from "../index";

describe("@repo/ui design system", () => {
  it("merges classes safely via cn()", () => {
    expect(cn("px-2 py-1", "px-4")).toBe("py-1 px-4");
  });

  it("renders all 6 WORKSPACE_ROLES in RoleBadge", () => {
    render(
      <div>
        {WORKSPACE_ROLES.map((role) => (
          <RoleBadge key={role} role={role} />
        ))}
      </div>,
    );

    expect(screen.getByText("Platform Admin")).toBeTruthy();
    expect(screen.getByText("Agency Owner")).toBeTruthy();
    expect(screen.getByText("Project Manager")).toBeTruthy();
    expect(screen.getByText("Editor")).toBeTruthy();
    expect(screen.getByText("Scriptwriter")).toBeTruthy();
    expect(screen.getByText("Client Reviewer")).toBeTruthy();
  });

  it("renders StatusBadge variants with accessible labels", () => {
    render(
      <div>
        <StatusBadge status="active" />
        <StatusBadge status="read_only" />
        <StatusBadge status="suspended" />
        <StatusBadge status="waived" />
      </div>,
    );

    expect(screen.getByText("Active")).toBeTruthy();
    expect(screen.getByText("Read-only")).toBeTruthy();
    expect(screen.getByText("Suspended")).toBeTruthy();
    expect(screen.getByText("Waived")).toBeTruthy();
  });

  it("renders StudioShell with hybrid top bar, collapsible rail, and mobile dock", () => {
    render(
      <StudioShell
        workspaceName="Acme Post"
        workspaceStatus="active"
        breadcrumbs={[{ label: "Team & Access" }]}
        notifications={[
          { id: "n1", title: "Owner invite accepted", detail: "2m ago" },
        ]}
        user={{
          name: "Raman Saklani",
          email: "raman@acmepost.studio",
          role: "agency_owner",
        }}
        navItems={[
          { id: "home", label: "Studio", href: "/", icon: HomeIcon, active: true },
          { id: "team", label: "Team", href: "/team", icon: UsersIcon },
          {
            id: "security",
            label: "Security",
            href: "/settings/security",
            icon: ShieldCheckIcon,
            section: "utility",
          },
        ]}
      >
        <div>Workspace canvas</div>
      </StudioShell>,
    );

    expect(screen.getByText("Workspace canvas")).toBeTruthy();
    expect(screen.getByLabelText("Studio navigation")).toBeTruthy();
    expect(screen.getByLabelText("Primary studio navigation")).toBeTruthy();
    expect(screen.getByLabelText("Mobile navigation")).toBeTruthy();
    expect(screen.getByLabelText("Notifications")).toBeTruthy();
    expect(screen.getAllByText("Team & Access").length).toBeGreaterThanOrEqual(1);

    const toggleRail = screen.getByLabelText("Expand sidebar");
    expect(toggleRail.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggleRail);
    expect(screen.getByLabelText("Collapse sidebar").getAttribute("aria-expanded")).toBe("true");
  });

  it("renders InputOTP with expected digit slots and Button variants", () => {
    render(
      <div>
        <InputOTP value="123456" onChange={() => {}} />
        <Button variant="outline">Save changes</Button>
      </div>,
    );

    const digitInputs = screen.getAllByRole("textbox");
    expect(digitInputs).toHaveLength(6);
    expect((digitInputs[0] as HTMLInputElement).value).toBe("1");
    expect(screen.getByRole("button", { name: "Save changes" })).toBeTruthy();
  });

  it("applies min-w-0 and shrink-safe workspace switcher classes for narrow mobile viewports", () => {
    const { container } = render(
      <StudioShell
        workspaceName="Obsidian Cut Post-Production Studio Long Name"
        workspaceStatus="active"
        workspaceOptions={[
          {
            id: "ws-1",
            name: "Obsidian Cut Studio",
            slug: "obsidian",
            active: true,
            onSelect: () => {},
          },
        ]}
        navItems={[
          { id: "home", label: "Studio", href: "/", icon: HomeIcon, active: true },
        ]}
      >
        <Card>Mobile safe card</Card>
      </StudioShell>,
    );

    const switcher = screen.getByLabelText("Switch studio");
    expect(switcher.className).toContain("min-w-0");
    expect(switcher.className).toContain("shrink");

    const card = container.querySelector('[data-slot="card"]');
    expect(card?.className).toContain("min-w-0");
  });
});
