/** The script of a project, on its page (FOLDERS-V2-AND-HIERARCHY-PLAN §13). */
import * as React from "react";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScriptSection } from "@/components/production/script-section";
import { renderWithTooltips } from "./render";
import { chooseValue } from "./choose";

const mocks = vi.hoisted(() => ({
  api: { listScripts: vi.fn(), getScript: vi.fn(), updateScript: vi.fn(), createScript: vi.fn(), createScriptVersion: vi.fn() },
  editor: vi.fn(),
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks.api } };
});
vi.mock("next/dynamic", () => ({
  default: () => (props: object) => {
    mocks.editor(props);
    return <div>editor</div>;
  },
}));

let scrollNear: () => void;
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        scrollNear = () => act(() => callback([{ isIntersecting: true } as IntersectionObserverEntry], this as never));
      }
      observe() {}
      disconnect() {}
    },
  );
  mocks.api.listScripts.mockResolvedValue({ scripts: [row("s1", "Pilot"), row("s2", "Teaser copy")], _perm: { actions: ["write_script"] } });
  mocks.api.getScript.mockImplementation((id: string) =>
    Promise.resolve({ script: { ...row(id, id === "s1" ? "Pilot" : "Teaser copy"), _perm: { actions: ["update"] } }, _perm: { actions: ["update"] }, comments: [] }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const row = (id: string, title: string) => ({ id, title, approvalStatus: "draft" });
const view = (search = "") =>
  renderWithTooltips(
    <NuqsTestingAdapter searchParams={search} hasMemory>
      <ScriptSection projectId="p1" />
    </NuqsTestingAdapter>,
  );
const shown = () => mocks.editor.mock.lastCall![0] as { scriptId: string; realtimeWsOrigin: string; editable: boolean; onStatusChange: (status: string) => void };

describe("the script of a project", () => {
  it("asks for nothing and loads no editor before one scrolls near", async () => {
    view();
    await act(async () => {});
    expect(mocks.api.listScripts).not.toHaveBeenCalled();
    scrollNear();
    expect(await screen.findByText("editor")).toBeTruthy();
    expect(mocks.api.listScripts).toHaveBeenCalledWith(undefined, { projectId: "p1", archived: "false" }, expect.anything());
  });

  it("connects on the host of the page, where the session cookie is sent", async () => {
    vi.stubEnv("NEXT_PUBLIC_REALTIME_URL", "http://realtime.elsewhere.test:4005");
    view();
    scrollNear();
    await screen.findByText("editor");
    expect(shown()).toMatchObject({ scriptId: "s1", editable: true, realtimeWsOrigin: `ws://${window.location.hostname}:4005` });
  });

  it("has a picker when there are several, and keeps the choice in the address", async () => {
    view("?script=s2");
    scrollNear();
    const picker = await screen.findByRole("combobox", { name: "Script" });
    await waitFor(() => expect(shown().scriptId).toBe("s2"));
    chooseValue(picker, "s1");
    await waitFor(() => expect(shown().scriptId).toBe("s1"));
    expect(screen.getByRole("link", { name: "Open script page" }).getAttribute("href")).toBe("/scripts/s1");
  });

  it("offers a first script to someone who may write one", async () => {
    mocks.api.listScripts.mockResolvedValue({ scripts: [], _perm: { actions: ["write_script"] } });
    mocks.api.createScript.mockResolvedValue({});
    view();
    scrollNear();
    fireEvent.click(await screen.findByRole("button", { name: "New script" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Pilot" } });
    fireEvent.click(screen.getByRole("button", { name: "Create script" }));
    await waitFor(() => expect(mocks.api.createScript).toHaveBeenCalledWith({ title: "Pilot", projectId: "p1", visibility: "project" }));
  });

  it("gives a reader the script without a way to change it", async () => {
    mocks.api.listScripts.mockResolvedValue({ scripts: [row("s1", "Pilot")], _perm: { actions: [] } });
    mocks.api.getScript.mockResolvedValue({ script: row("s1", "Pilot"), _perm: { actions: [] } });
    view();
    scrollNear();
    await screen.findByText("editor");
    expect(shown().editable).toBe(false);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText("Pilot")).toBeTruthy();
  });

  it("saves a version every five minutes, but only while the script is live", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.api.createScriptVersion.mockResolvedValue({});
    view();
    scrollNear();
    await screen.findByText("editor");
    await act(() => vi.advanceTimersByTimeAsync(300_000));
    expect(mocks.api.createScriptVersion).not.toHaveBeenCalled();
    act(() => shown().onStatusChange("live"));
    await act(() => vi.advanceTimersByTimeAsync(300_000));
    expect(mocks.api.createScriptVersion).toHaveBeenCalledTimes(1);
  });
});
