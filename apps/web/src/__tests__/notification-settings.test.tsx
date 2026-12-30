import * as React from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const shell = vi.hoisted(() => ({ signedIn: false, platformAdmin: false }));
import { NotificationSettingsClient } from "@/components/settings/notification-settings-client";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/auth-client", () => ({ hasActiveSession: async () => shell.signedIn }));
vi.mock("@/lib/api-client", () => ({
  api: {
    getMe: async () => ({
      user: { id: "u1", name: "Priya", email: "priya@starship.test", isPlatformAdmin: shell.platformAdmin },
      memberships: [{ id: "m1", workspaceName: "Starship", workspaceSlug: "starship", role: "editor", workspaceStatus: "active" }],
    }),
    getNotificationPreferences: async () => ({ preferences: null, _perm: { actions: [] } }),
  },
}));
// What the shell is told: it draws the rail from the role.
vi.mock("@/components/studio/app-studio-frame", () => ({
  AppStudioFrame: ({ children, user }: { children: React.ReactNode; user?: { role?: string } | null }) => (
    <div data-testid="shell" data-role={user?.role ?? ""}>
      {children}
    </div>
  ),
}));
vi.mock("@/components/settings/settings-panes", () => ({ SettingsPanes: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  shell.signedIn = false;
  shell.platformAdmin = false;
});

describe("the nav rail of the notification settings", () => {
  it.each([false, true])("is told the member's role, also for a platform admin (%s)", async (platformAdmin) => {
    const errors = vi.spyOn(console, "error");
    Object.assign(shell, { signedIn: true, platformAdmin });
    render(<NotificationSettingsClient initialMode="tenant" initialTenantSlug="starship" />);
    await waitFor(() => expect(screen.getByTestId("shell").dataset.role).toBe("editor"));
    await act(async () => {});
    expect(errors).not.toHaveBeenCalled();
  });
});

describe("what the notification settings say about reading notifications", () => {
  it("points at the Inbox, not at a bell that is not there", () => {
    const { container } = render(<NotificationSettingsClient initialMode="tenant" initialTenantSlug="starship" />);
    expect(container.textContent).toContain("Inbox");
    expect(container.textContent).not.toMatch(/bell/i);
  });

  it("offers no way into chat", () => {
    render(<NotificationSettingsClient initialMode="tenant" initialTenantSlug="starship" />);
    expect(screen.queryByRole("button", { name: /chat/i })).toBeNull();
  });
});
