/** Home offers no Puck editor, and no card whose numbers do not add up. */
import * as React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getWorkload: vi.fn(),
  getDashboardLayout: vi.fn(),
  getPayoutSummary: vi.fn(),
  listTasks: vi.fn(),
}));

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks } };
});
vi.mock("@puckeditor/core", () => ({
  Puck: () => <div>puck editor</div>,
  Render: () => <div>puck render</div>,
}));
vi.mock("@puckeditor/core/puck.css", () => ({}));

import { StudioPuckDashboard } from "@/components/dashboard/studio-puck-dashboard";

const workload = {
  summary: { activeCount: 0, overdue: 0, dueSoon: 0, inReview: 0, deliveredThisWeek: 0, inactiveCount: 0 },
  editors: [],
  uploadCadence: [{ date: "2026-12-01", count: 3 }],
  clipsNeedingRevision: [],
  storage: { usedBytes: 0, quotaBytes: 1, burstBytes: 1 },
};

afterEach(cleanup);

describe("Home dashboard", () => {
  it.each(["agency_owner", "project_manager", "editor", "scriptwriter", null] as const)(
    "%s: no Customize, no Puck, no upload cadence",
    async (role) => {
      mocks.getWorkload.mockResolvedValue(workload);
      mocks.getDashboardLayout.mockResolvedValue({ layout: { root: {}, content: [] }, isCustom: false });
      mocks.getPayoutSummary.mockResolvedValue({ editors: [], requests: [] });
      mocks.listTasks.mockResolvedValue({ tasks: [] });
      const { container } = render(<StudioPuckDashboard role={role} actorUserId="u" />);
      // The loaded view is the one with the `space-y-4` wrapper; before it, only the progress bar.
      await vi.waitFor(() => expect(container.querySelector("div.space-y-4")).not.toBeNull());
      expect(screen.queryByRole("button", { name: /customi[sz]e|exit editor/i })).toBeNull();
      expect(screen.queryByText(/puck (editor|render)/)).toBeNull();
      expect(screen.queryByText(/upload cadence/i)).toBeNull();
    },
  );
});

describe("owner hero with more payout requests than one page", () => {
  it.each(["paid", "pending"])("page 1 holds only a %s request: 50+, not urgent, to /payouts", async (status) => {
    mocks.getWorkload.mockResolvedValue(workload);
    mocks.getDashboardLayout.mockResolvedValue({ layout: { root: {}, content: [] }, isCustom: false });
    mocks.getPayoutSummary.mockResolvedValue({ editors: [], requests: [{ id: "r", status }], requestsNextCursor: "more" });
    render(<StudioPuckDashboard role="agency_owner" actorUserId="u" />);
    expect(await screen.findByText("50+")).toBeDefined();
    expect(screen.getByText("50+ payouts · 0 overdue · 0 inactive")).toBeDefined();
    expect(screen.getByText("Open Payouts to check for pending requests.")).toBeDefined();
    expect(screen.getByRole("link", { name: "Review payouts" }).getAttribute("href")).toBe("/payouts");
  });
});

describe("the storage card", () => {
  const load = async (storage: object | undefined, role: "agency_owner" | "project_manager") => {
    mocks.getWorkload.mockResolvedValue({ ...workload, storage });
    mocks.getDashboardLayout.mockResolvedValue({ layout: { root: {}, content: [] }, isCustom: false });
    mocks.getPayoutSummary.mockResolvedValue({ editors: [], requests: [] });
    render(<StudioPuckDashboard role={role} actorUserId="u" />);
    await screen.findByText("Activity");
  };

  it("shows the owner what the server sent", async () => {
    await load({ usedBytes: 2 * 1024 ** 3, quotaBytes: 8 * 1024 ** 3, burstBytes: 9 * 1024 ** 3 }, "agency_owner");
    expect(screen.getByRole("heading", { name: "Storage" })).toBeDefined();
    expect(screen.getByText("25%")).toBeDefined();
  });

  it("is absent, not zero, for someone the server sent no storage", async () => {
    await load(undefined, "project_manager");
    expect(screen.queryByRole("heading", { name: /storage/i })).toBeNull();
    expect(screen.queryByText(/\bGB\b/)).toBeNull();
  });
});
