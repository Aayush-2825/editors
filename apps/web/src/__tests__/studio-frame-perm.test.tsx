/** Tenant navigation is what `_perm` allows, and never offers the platform console. */
import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";

const session = vi.hoisted(() => ({ actions: [] as string[] }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/" }));
vi.mock("@/lib/auth-client", () => ({ hasActiveSession: () => Promise.resolve(false), authClient: {} }));
vi.mock("@/components/providers", () => ({
  useWorkspaceSession: () => ({
    me: null,
    currentWorkspace: {
      workspace: { name: "Starship Studio", status: "active" },
      // A platform admin and owner: neither adds anything `_perm` does not.
      actor: { name: "Maya", email: "maya@starship.test", role: "agency_owner", isPlatformAdmin: true },
      _perm: { actions: session.actions },
    },
  }),
}));
vi.mock("@/components/notifications/notification-provider", () => ({
  useWorkspaceNotifications: () => ({ notifications: [], markRead: vi.fn(), markAllRead: vi.fn() }),
}));
vi.mock("@/components/chat/quick-chat-drawer", () => ({ QuickChatDrawer: () => null }));

const link = (href: string) => document.querySelector(`a[href="${href}"]`);

describe("tenant shell navigation", () => {
  it.each([
    [[] as string[], false],
    [["view_payouts", "view_team", "view_billing"], true],
  ])("with actions %j the gated links show: %s", (actions, shown) => {
    session.actions = actions;
    render(
      <AppStudioFrame mode="tenant" workspaceName="Studio">
        <p>page</p>
      </AppStudioFrame>,
    );
    expect(screen.getByText("page")).toBeDefined();
    for (const href of ["/payouts", "/team", "/billing"]) expect([href, link(href) !== null]).toEqual([href, shown]);
    expect(link("/admin")).toBeNull();
  });
});
