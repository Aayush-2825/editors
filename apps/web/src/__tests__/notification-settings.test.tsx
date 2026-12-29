import * as React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NotificationSettingsClient } from "@/components/settings/notification-settings-client";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/auth-client", () => ({ hasActiveSession: async () => false }));
vi.mock("@/components/studio/app-studio-frame", () => ({ AppStudioFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/settings/settings-panes", () => ({ SettingsPanes: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

afterEach(cleanup);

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
