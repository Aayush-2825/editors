/** The page of a script (P4-B2): publishing, versions, Restore and the warning before the client reads a comment. */
import * as React from "react";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ScriptPage from "@/app/scripts/[scriptId]/page";
import { ToastProvider } from "@/components/ui/toast";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  getScript: vi.fn(),
  updateScript: vi.fn(),
  createScriptVersion: vi.fn(),
  listScriptVersions: vi.fn(),
  restoreScriptVersion: vi.fn(),
  getScriptVersion: vi.fn(),
  listScriptVersionComments: vi.fn(),
  createScriptVersionComment: vi.fn(),
  setScriptVersionVisibility: vi.fn(),
  listReviewerCandidates: vi.fn(),
  requestReview: vi.fn(),
}));
// As the server sends an open request about a script: it names no `versionId`, only its subject.
const OPEN_REQUEST = {
  id: "r1", versionId: null, stage: "internal", rule: "any", isFinal: false, status: "open", message: null, dueAt: null, rowVersion: 2,
  requestedBy: { id: "u", name: "Ada" }, reviewers: [], subject: { kind: "script_version", id: "v1", containerId: "p1", title: "Pilot" },
  _perm: { actions: ["amend_reviewers"] },
};
interface EditorProps {
  realtimeWsOrigin: string;
  editable: boolean;
  onStatusChange: (status: string) => void;
}
const editor = vi.hoisted(() => ({ props: {} as object }));
const become = (status: string) => act(() => (editor.props as EditorProps).onStatusChange(status));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks } };
});
vi.mock("next/navigation", () => ({ useParams: () => ({ scriptId: "s1" }), useRouter: () => ({ push: vi.fn() }) }));
vi.mock("next/dynamic", () => ({
  default: () => (props: object) => {
    editor.props = props;
    return <div>editor</div>;
  },
}));
vi.mock("@/components/studio/app-studio-frame", () => ({
  AppStudioFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

let inProject: string | null = null;
const script = (actions: string[]) => ({
  _perm: { actions },
  comments: [],
  script: {
    id: "s1",
    title: "Pilot",
    projectId: inProject,
    visibility: "workspace",
    approvalStatus: "draft",
    productionStatus: "drafted",
    hook: null,
    targetPlatform: null,
    targetDurationSeconds: null,
    archivedAt: null,
    convertedProjectId: null,
    createdByUserId: "u",
    updatedAt: "2026-12-22T10:00:00Z",
    rowVersion: 4,
    _perm: { actions },
  },
});
const version = (number: number) => ({
  id: `v${number}`,
  scriptId: "s1",
  versionNumber: number,
  title: "Pilot",
  label: `Cut ${number}`,
  reason: "manual",
  isPublished: true,
  reviewStatus: "draft",
  isClientVisible: false,
  createdByName: "Ada",
  createdAt: "2026-12-22T10:00:00Z",
  rowVersion: 1,
});

const open = async (actions = ["view", "update", "publish_version"]) => {
  mocks.getScript.mockResolvedValue(script(actions));
  renderWithTooltips(
    <NuqsTestingAdapter>
      <ToastProvider>
        <ScriptPage />
      </ToastProvider>
    </NuqsTestingAdapter>,
  );
  await screen.findByText("editor");
};
const panel = async (tab: string) => {
  fireEvent.click(screen.getByRole("button", { name: "Review and history" }));
  fireEvent.click(await screen.findByText(tab));
};

beforeEach(() => {
  vi.resetAllMocks();
  inProject = null;
  // Radix measures its checkbox.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  mocks.listScriptVersions.mockResolvedValue({ versions: [version(1)], nextCursor: null });
  // As the server answers: a script version's row version is its own field, not in `_perm`.
  mocks.getScriptVersion.mockResolvedValue({
    version: { ...version(1), rowVersion: 7, plainText: "Old words", content: [], openRequest: null, decisions: [], _perm: { actions: ["view", "comment_internal", "comment_client", "set_client_visible", "request_review_client"] } },
  });
  mocks.setScriptVersionVisibility.mockResolvedValue({});
  mocks.requestReview.mockResolvedValue({});
  mocks.listReviewerCandidates.mockResolvedValue({ candidates: [{ userId: "c1", name: "Cleo", image: null, role: "client_reviewer" }] });
  mocks.listScriptVersionComments.mockResolvedValue({ comments: [], nextCursor: null });
  mocks.createScriptVersionComment.mockResolvedValue({});
  mocks.restoreScriptVersion.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("the page of a script", () => {
  it.each([
    ["someone who writes", ["view", "update", "publish_version"]],
    ["a reader", ["view"]],
  ])("says Approved once to %s, when the review and the production status agree", async (_, actions) => {
    const approved = script(actions);
    approved.script.approvalStatus = "approved";
    approved.script.productionStatus = "approved";
    mocks.getScript.mockResolvedValue(approved);
    renderWithTooltips(
      <NuqsTestingAdapter>
        <ToastProvider>
          <ScriptPage />
        </ToastProvider>
      </NuqsTestingAdapter>,
    );
    await screen.findByText("editor");
    // The closed list's own options are not on screen.
    expect(screen.getAllByText("Approved", { ignore: "option" })).toHaveLength(1);
  });

  it("connects the live script on the page's own host, and has no Approve of its own", async () => {
    vi.stubEnv("NEXT_PUBLIC_REALTIME_URL", "http://realtime.elsewhere.test:4005");
    await open();
    expect((editor.props as EditorProps).realtimeWsOrigin).toBe(`ws://${window.location.hostname}:4005`);
    expect(screen.getByRole("heading", { level: 1, name: "Pilot" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /approve/i })).toBeNull();
  });

  it("publishes only while connected, and says how many blocks the client will not see", async () => {
    mocks.createScriptVersion.mockResolvedValue({ version: { versionNumber: 2 }, strippedBlockCount: 3 });
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Publish version" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Cut 2" } });
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    expect(mocks.createScriptVersion).not.toHaveBeenCalled();
    become("live");
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(mocks.createScriptVersion).toHaveBeenCalledWith("s1", "Cut 2", "manual"));
    expect(await screen.findByText("3 blocks will not be shown to the client.")).toBeTruthy();
    expect(mocks.updateScript).not.toHaveBeenCalled();
  });

  it("restores a version after a second press", async () => {
    await open();
    await panel("Versions");
    fireEvent.click(await screen.findByRole("button", { name: "Restore" }));
    expect(mocks.restoreScriptVersion).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Replace the draft" }));
    await waitFor(() => expect(mocks.restoreScriptVersion).toHaveBeenCalledWith("s1", "v1"));
  });

  it("offers a reader no Restore and no publishing", async () => {
    await open(["view"]);
    expect(screen.queryByRole("button", { name: "Publish version" })).toBeNull();
    await panel("Versions");
    await screen.findByText("v1 · Cut 1");
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
    expect((editor.props as EditorProps).editable).toBe(false);
  });

  it("lists the last five versions, and all of them when asked", async () => {
    mocks.listScriptVersions.mockResolvedValue({ versions: [7, 6, 5, 4, 3, 2, 1].map(version), nextCursor: null });
    await open();
    await panel("Versions");
    await waitFor(() => expect(screen.getAllByRole("button", { name: "View" })).toHaveLength(5));
    fireEvent.click(screen.getByRole("button", { name: "Show all 7" }));
    expect(screen.getAllByRole("button", { name: "View" })).toHaveLength(7);
  });

  it("warns before a comment is for the client, and keeps it for the team when that is called off", async () => {
    await open();
    await panel("Comments");
    fireEvent.click(await screen.findByText("v1"));
    const box = await screen.findByRole("checkbox", { name: "Client can see" });
    fireEvent.click(box);
    let dialog = await screen.findByRole("dialog", { name: "Show this comment to the client?" });
    expect(within(dialog).getByText("The client will see this and you can't undo it.")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(box.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(box);
    dialog = await screen.findByRole("dialog", { name: "Show this comment to the client?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Show to client" }));
    fireEvent.change(screen.getByLabelText("Comment on this version"), { target: { value: "Ready" } });
    fireEvent.click(await screen.findByRole("button", { name: "Post to client" }));
    await waitFor(() => expect(mocks.createScriptVersionComment).toHaveBeenCalledWith("v1", { body: "Ready", blockId: null, visibility: "client" }));
  });

  it("sends the version's row version when showing it to the client or sending it", async () => {
    inProject = "p1";
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Review and history" }));
    fireEvent.click(await screen.findByRole("button", { name: "Internal only" }));
    await waitFor(() => expect(mocks.setScriptVersionVisibility).toHaveBeenCalledWith("v1", true, 7));

    fireEvent.click(screen.getByRole("button", { name: "Send to client" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /Cleo/ }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Send v1 to the client" })).getByRole("button", { name: "Send to client" }));
    await waitFor(() => expect(mocks.requestReview).toHaveBeenCalled());
    expect(mocks.requestReview.mock.calls[0]![1]).toMatchObject({ stage: "client", expectedRowVersion: 7 });
  });

  it("asks who may review a script by the version the request is about", async () => {
    inProject = "p1";
    mocks.getScriptVersion.mockResolvedValue({
      version: { ...version(1), plainText: "", content: [], openRequest: OPEN_REQUEST, decisions: [], _perm: { actions: ["view"] } },
    });
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Review and history" }));
    fireEvent.click(await screen.findByRole("button", { name: "Edit reviewers" }));
    await waitFor(() => expect(mocks.listReviewerCandidates).toHaveBeenCalled());
    expect(mocks.listReviewerCandidates.mock.calls[0]![0]).toBe("v1");
  });

  it.each([
    ["client", "Post to client", true],
    ["internal", "Post", false],
  ])("answers in the audience of the thread (%s), with no choice to make", async (visibility, send, warned) => {
    mocks.listScriptVersionComments.mockResolvedValue({
      comments: [{ id: "n1", parentId: null, blockId: null, authorDisplayName: "Cleo", plainText: "Why?", visibility, resolvedAt: null, createdAt: "2026-12-22T10:00:00Z", _perm: { actions: [] } }],
      nextCursor: null,
    });
    await open();
    await panel("Comments");
    fireEvent.click(await screen.findByText("v1"));
    fireEvent.click(await screen.findByRole("button", { name: "Reply" }));
    expect(screen.queryByRole("checkbox", { name: "Client can see" })).toBeNull();
    expect(screen.queryByText("The client will see this and you can't undo it.") !== null).toBe(warned);
    fireEvent.change(screen.getByLabelText("Comment on this version"), { target: { value: "Because." } });
    fireEvent.click(screen.getByRole("button", { name: send }));
    await waitFor(() => expect(mocks.createScriptVersionComment).toHaveBeenCalledWith("v1", { body: "Because.", parentId: "n1" }));
  });

  it("saves a copy every five minutes while the script is live, and sends no text", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.createScriptVersion.mockResolvedValue({});
    await open();
    become("live");
    await act(() => vi.advanceTimersByTimeAsync(300_000));
    expect(mocks.createScriptVersion).toHaveBeenCalledWith("s1", expect.stringContaining("Auto-save"), "auto");
    expect(mocks.updateScript).not.toHaveBeenCalled();
  });
});
