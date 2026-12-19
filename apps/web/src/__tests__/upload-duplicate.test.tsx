/** A file that looks like an existing cut is asked about before any byte is sent. */
import * as React from "react";
import { createHash } from "node:crypto";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectVideosPanel } from "@/components/video/project-videos-panel";
import type { DuplicateSuggestion } from "@repo/shared";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  listProjectVideos: vi.fn(),
  listProjectFolders: vi.fn(),
  createUpload: vi.fn(),
  abortUpload: vi.fn(),
  completeUpload: vi.fn(),
  upload: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@repo/ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@repo/ui")>()),
  toast: mocks.toast,
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  const { upload, toast, ...api } = mocks;
  void [upload, toast];
  return { ...actual, api: { ...actual.api, ...api } };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/" }));
vi.mock("@uppy/aws-s3", () => ({ default: class {} }));
vi.mock("@uppy/core", () => ({
  default: class {
    use() {}
    on() {}
    addFile() {}
    upload = mocks.upload;
    cancelAll() {}
    destroy() {}
  },
}));

const suggestion = (match: "name" | "content"): DuplicateSuggestion => ({
  deliverableId: "d1",
  name: "Teaser",
  nextVersionNumber: 3,
  match,
  matchedVersionNumber: match === "content" ? 2 : null,
});
const session = (id: string, duplicateSuggestion: DuplicateSuggestion | null = null) => ({
  id,
  partSizeBytes: 1,
  objectKey: "k",
  duplicateSuggestion,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.createUpload.mockReset();
  mocks.listProjectVideos.mockResolvedValue({ assets: [], _perm: { actions: ["upload"] } });
  mocks.listProjectFolders.mockResolvedValue({ folders: [] });
  mocks.abortUpload.mockResolvedValue({});
  mocks.completeUpload.mockResolvedValue({ result: {} });
  mocks.upload.mockResolvedValue({ failed: [] });
});
afterEach(cleanup);

const file = (name = "teaser v3.mp4") => new File(["hello"], name, { type: "video/mp4" });
async function choose(...files: File[]) {
  renderWithTooltips(<ProjectVideosPanel projectId="p1" />);
  await screen.findByLabelText(/Asset title/);
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  await act(async () => {
    fireEvent.change(input, { target: { files } });
  });
}
const press = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
};
const ask = () => screen.findByRole("dialog");

describe("a name that matches", () => {
  beforeEach(() => {
    mocks.createUpload
      .mockResolvedValueOnce(session("s1", suggestion("name")))
      .mockResolvedValueOnce(session("s2"));
  });

  it("asks before sending anything, with a hash of size, head and tail", async () => {
    await choose(file());
    expect((await ask()).textContent).toContain("This looks like a new version of Teaser.");
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.createUpload.mock.calls[0]![0].partialHash).toBe(
      createHash("sha256").update("5hellohello").digest("hex"),
    );
  });

  it("adds it as the next version under a new key", async () => {
    await choose(file());
    await ask();
    await press("Add as v3");
    await waitFor(() => expect(mocks.completeUpload).toHaveBeenCalledWith("s2"));
    expect(mocks.abortUpload).toHaveBeenCalledWith("s1");
    const [first, second] = mocks.createUpload.mock.calls;
    expect(second![0]).toMatchObject({ intent: "new_version", targetDeliverableId: "d1", projectId: "p1" });
    expect(second![0]).not.toHaveProperty("newDeliverableName");
    expect(second![1]).not.toBe(first![1]);
  });

  it("keeps it separate", async () => {
    await choose(file());
    await ask();
    await press("Keep as separate");
    await waitFor(() => expect(mocks.completeUpload).toHaveBeenCalledWith("s1"));
    expect(mocks.abortUpload).not.toHaveBeenCalled();
    expect(mocks.createUpload).toHaveBeenCalledTimes(1);
  });

  it("sends nothing when the dialog is dismissed", async () => {
    await choose(file());
    fireEvent.keyDown(await ask(), { key: "Escape" });
    await waitFor(() => expect(mocks.abortUpload).toHaveBeenCalledWith("s1"));
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.toast.error).not.toHaveBeenCalled();
  });
});

describe("a file that is already there", () => {
  beforeEach(() => {
    mocks.createUpload.mockResolvedValue(session("s1", suggestion("content")));
  });

  it("can be added anyway", async () => {
    await choose(file());
    expect((await ask()).textContent).toContain("This exact file is already uploaded as v2 of Teaser, add anyway?");
    await press("Add anyway");
    await waitFor(() => expect(mocks.completeUpload).toHaveBeenCalledWith("s1"));
  });

  it("is cancelled by default", async () => {
    await choose(file());
    await ask();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
    await press("Cancel");
    await waitFor(() => expect(mocks.abortUpload).toHaveBeenCalledWith("s1"));
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(mocks.toast.error).not.toHaveBeenCalled();
  });

  it("asks about one file at a time", async () => {
    await choose(file("a.mp4"), file("b.mp4"));
    await ask();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(mocks.createUpload).toHaveBeenCalledTimes(1);
    await press("Cancel");
    await ask();
    expect(mocks.createUpload).toHaveBeenCalledTimes(2);
  });
});
