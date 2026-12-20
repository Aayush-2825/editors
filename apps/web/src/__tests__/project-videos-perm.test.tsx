/** The videos panel offers only what `_perm.actions` lists (Invariant 11). */
import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { ProjectVideosPanel } from "@/components/video/project-videos-panel";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({ listProjectVideos: vi.fn(), listProjectFolders: vi.fn() }));

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks } };
});

const asset = (actions: string[], versionActions: string[]) => ({
  id: "asset-1",
  projectId: "p",
  taskId: null,
  title: "Teaser",
  folderName: "Selects",
  assetKind: "edit",
  isClientVisible: false,
  createdById: null,
  createdAt: "",
  updatedAt: "",
  _perm: { actions },
  versions: [
    {
      id: "v1",
      assetId: "asset-1",
      versionNumber: 1,
      fileSizeBytes: 10,
      transcodeStatus: "ready",
      isClientVisible: false,
      _perm: { actions: versionActions },
    },
  ],
});

async function panel(project: string[], actions: string[], versionActions: string[]) {
  mocks.listProjectVideos.mockResolvedValue({
    assets: [asset(actions, versionActions)],
    _perm: { actions: project },
    folderCounts: { all: 1, unfiled: 0, archived: 0, folders: [{ folderName: "Selects", count: 1 }] },
  });
  renderWithTooltips(<ProjectVideosPanel projectId="p" />);
  await screen.findByText("Teaser");
}

const shown = (name: string | RegExp) => screen.queryAllByRole("button", { name }).length > 0;

describe("ProjectVideosPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listProjectFolders.mockResolvedValue({ folders: [{ id: "f1", name: "Selects" }] });
  });

  it("offers nothing the server did not allow", async () => {
    await panel([], [], []);
    for (const name of ["Download", "Download all", "Add folder", "Delete folder Selects", "Upload videos", "Archive"]) {
      expect([name, shown(name)]).toEqual([name, false]);
    }
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("offers Archive where the server allows it, without Delete", async () => {
    await panel([], ["archive"], []);
    expect(shown("Archive")).toBe(true);
    expect(shown(/^Delete/)).toBe(false);
  });

  it("offers download and each folder action the server allowed", async () => {
    await panel(["create_folder", "delete_folder"], ["update"], ["download"]);
    for (const name of ["Download", "Download all", "Add folder", "Delete folder Selects"]) {
      expect([name, shown(name)]).toEqual([name, true]);
    }
    expect(screen.queryByRole("combobox")).not.toBeNull();
  });
});
