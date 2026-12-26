/** SV1b: the script page sends no content anywhere, and offers no restore. */
import * as React from "react";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ScriptEditorPage from "@/app/scripts/[scriptId]/page";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  getCurrentWorkspace: vi.fn(),
  getScript: vi.fn(),
  updateScript: vi.fn(),
  createScriptVersion: vi.fn(),
}));
/** The editor's side of the page. It offers its content, as it once did, to show that the page sends none of it. */
interface EditorProps {
  realtimeWsOrigin?: string;
  onStatusChange?: (status: string) => void;
  onSnapshotReady?: (getter: () => object) => void;
}
const editor = vi.hoisted(() => ({ props: {} as object }));
const become = (status: string) => act(() => (editor.props as EditorProps).onStatusChange?.(status));
const connected = () => become("live");
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks } };
});
vi.mock("next/navigation", () => ({ useParams: () => ({ scriptId: "s1" }), useRouter: () => ({ push: vi.fn() }) }));
vi.mock("next/dynamic", () => ({
  default: () => (props: EditorProps) => {
    editor.props = props;
    props.onSnapshotReady?.(() => ({ sectionTitles: [], plainText: "Old text", yjsState: "AAA=" }));
    return <div>editor</div>;
  },
}));
vi.mock("@/components/studio/app-studio-frame", () => ({
  AppStudioFrame: ({ children, headerActions }: { children: React.ReactNode; headerActions: React.ReactNode }) => (
    <div>
      <header>{headerActions}</header>
      {children}
    </div>
  ),
}));

const open = async () => {
  renderWithTooltips(<ScriptEditorPage />);
  await screen.findByText("editor");
};

beforeEach(() => {
  mocks.getCurrentWorkspace.mockResolvedValue({ workspace: { name: "Studio", status: "active" }, actor: { name: "Ada", email: "a@x.test", role: "scriptwriter" } });
  mocks.getScript.mockResolvedValue({
    _perm: { actions: ["view_studio", "write_script", "comment_script"] },
    script: { id: "s1", title: "Pilot", projectId: null, visibility: "workspace", approvalStatus: "draft", plainText: "Text", allowedUserIds: [], convertedProjectId: null, createdByUserId: "u", updatedAt: "2026-12-22T10:00:00Z" },
    versions: [{ id: "v1", versionNumber: 1, label: "Approved cut", reason: "manual", createdAt: "2026-12-22T10:00:00Z" }],
    comments: [],
    approvals: [],
  });
  mocks.updateScript.mockResolvedValue({ script: { id: "s1" } });
  mocks.createScriptVersion.mockResolvedValue({ version: { id: "v2" } });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("ScriptEditorPage", () => {
  it("has its title in the size of a page title, also where it can be changed", async () => {
    await open();
    // Marked important: the merge of class names in @repo/ui takes `text-h1` for a colour and drops it.
    expect(screen.getByDisplayValue("Pilot").className.split(" ")).toContain("text-h1!");
  });

  it("connects the live script on the page's own host, where the session cookie is sent", async () => {
    vi.stubEnv("NEXT_PUBLIC_REALTIME_URL", "http://realtime.elsewhere.test:4005");
    await open();
    expect((editor.props as EditorProps).realtimeWsOrigin).toBe(`ws://${window.location.hostname}:4005`);
  });

  it("puts its buttons in the top bar, and on a phone above the script, where they fit", async () => {
    await open();
    const bar = () => screen.getByRole("banner");
    expect(bar().contains(screen.getByRole("button", { name: "Save" }))).toBe(true);
    cleanup();
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    await open();
    expect(bar().textContent).toBe("");
    expect(screen.getAllByRole("button", { name: "Save" })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Toggle inspector" })).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it("lists versions without a way to restore one", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: /versions/i }));
    expect(await screen.findByText(/Approved cut/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /restore/i })).toBeNull();
  });

  it("names each state of the live script, and calls only a connected one live", async () => {
    await open();
    expect(screen.getByText("Opening")).toBeTruthy();
    for (const [status, label] of [
      ["live", "Live"],
      ["offline", "Offline"],
      ["unreachable", "Offline"],
      ["evicted", "Closed"],
      ["refused", "Closed"],
      ["too-large", "Not saving"],
    ] as const) {
      become(status);
      expect(screen.getByText(label), status).toBeTruthy();
      expect(screen.queryByText("Syncing")).toBeNull();
    }
  });

  it("saves the title and nothing of the text", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.updateScript).toHaveBeenCalledTimes(1));
    expect(mocks.updateScript.mock.calls[0]).toEqual(["s1", { title: "Pilot" }]);
  });

  it("makes a version without sending text, and only while the live script is connected", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: /versions/i }));
    const label = await screen.findByPlaceholderText("Snapshot label…");
    fireEvent.change(label, { target: { value: "Cut 2" } });
    fireEvent.submit(label.closest("form")!);
    expect(mocks.createScriptVersion).not.toHaveBeenCalled();
    connected();
    fireEvent.submit(label.closest("form")!);
    await waitFor(() => expect(mocks.createScriptVersion).toHaveBeenCalledWith("s1", "Cut 2", "manual"));
    expect(mocks.updateScript).not.toHaveBeenCalled();
  });

  it("the five-minute snapshot sends no text either", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open();
    connected();
    await act(() => vi.advanceTimersByTimeAsync(300_000));
    expect(mocks.createScriptVersion).toHaveBeenCalledTimes(1);
    expect(mocks.updateScript).not.toHaveBeenCalled();
  });
});
