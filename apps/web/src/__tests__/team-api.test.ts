/** The addresses Team and Home ask, and what an invitation is sent again with. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api-client";

const fetched = vi.fn();
beforeEach(() => {
  fetched.mockImplementation(() => Promise.resolve(new Response("{}", { status: 200 })));
  vi.stubGlobal("fetch", fetched);
});
afterEach(() => {
  vi.unstubAllGlobals();
  fetched.mockReset();
});

const asked = () => {
  const url = new URL(String(fetched.mock.calls[0]![0]));
  return `${url.pathname}${url.search}`;
};

describe("the team dashboard", () => {
  it("is read with its filters, order and cursor, and nothing that is not set", async () => {
    await api.getTeamDashboard({ role: "editor", alert: "overdue", sort: "workload", direction: "desc", cursor: "c1", clientId: undefined });
    expect(asked()).toBe("/api/v1/workspace/team-dashboard?role=editor&alert=overdue&sort=workload&direction=desc&cursor=c1");
  });

  it("is read for one person", async () => {
    await api.getTeamPerson("u/1", { tasksCursor: "t2" });
    expect(asked()).toBe("/api/v1/workspace/team-dashboard/u%2F1?tasksCursor=t2");
  });

  it("is exported with the same filters", () => {
    const url = new URL(api.getTeamCsvUrl({ role: "editor", projectId: "p1", sort: "name", direction: "asc" }));
    expect(`${url.pathname}${url.search}`).toBe(
      "/api/v1/workspace/team-dashboard/export.csv?role=editor&projectId=p1&sort=name&direction=asc",
    );
  });
});

it("Home is one request", async () => {
  await api.getHome();
  expect(asked()).toBe("/api/v1/workspace/home");
});
