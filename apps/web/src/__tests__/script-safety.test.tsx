/** What a script may show and lead to (P4-B2): ids in blocks, nothing of what is not available, no unsafe links. */
import * as React from "react";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PortalScripts } from "@/components/portal/portal-scripts";
import type { ScriptBlock } from "@repo/shared";
import { ScriptBlocks } from "@/components/review/script-document";
import { OutsideScript } from "@/components/review/script-outside";
import { MediaCard } from "@/components/scripts/media-card";
import { ReferencesProvider } from "@/components/scripts/references";
import { safeHref } from "@/lib/safe-href";
import { runningTime, shotCsv, shotList, strippedNotice } from "@/lib/script-doc";
import { blockFor, MEDIA_TYPE, readMedia, setMediaData } from "@/lib/script-media";
import type { OutsideScriptVersion } from "@/lib/script-wire";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({ resolveReferences: vi.fn(), listPortalScripts: vi.fn() }));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks } };
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const block = (id: string, type: string, props: Record<string, string | boolean> = {}, content: ScriptBlock["content"] = []): ScriptBlock => ({
  id,
  type,
  props,
  content,
  children: [],
});
const words = (text: string) => [{ type: "text" as const, text, styles: {} }];
const link = (href: string, text: string) => ({ type: "link" as const, href, content: words(text) });

describe("a link in a script", () => {
  it.each([
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    " javascript:alert(1)",
    "java\nscript:alert(1)",
    "data:text/html,x",
    "vbscript:x",
    "file:///etc/passwd",
    "//evil.test/x",
    "/settings",
    "",
  ])("is none for %j", (href) => expect(safeHref(href)).toBeNull());

  it.each(["https://a.test/x", "http://a.test", "mailto:a@b.test"])("is one for %s", (href) => expect(safeHref(href)).not.toBeNull());

  it("reads as words, not as a link, where the address is not allowed", () => {
    renderWithTooltips(
      <ScriptBlocks blocks={[block("p", "paragraph", {}, [link("javascript:alert(1)", "bad"), link("https://a.test/", "good")])]} renderCard={() => null} />,
    );
    expect(screen.getByText("bad").closest("a")).toBeNull();
    expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["https://a.test/"]);
  });
});

describe("a card", () => {
  it("shows that it is not available, and nothing of what the block kept", async () => {
    mocks.resolveReferences.mockResolvedValue({ items: [{ kind: "project_file", id: "f1", available: false }] });
    const reference = { kind: "project_file" as const, id: "f1" };
    const { container } = renderWithTooltips(
      <ReferencesProvider blocks={[block("b", "assetCard", { kind: "project_file", assetId: "f1", title: "Secret cut.mp4", url: "https://a.test/s" })]}>
        <MediaCard reference={reference} />
      </ReferencesProvider>,
    );
    await screen.findByText("Not available");
    expect(container.textContent).toBe("Not available");
    expect(container.querySelector("a, img, button")).toBeNull();
    expect(mocks.resolveReferences).toHaveBeenCalledWith([reference], expect.anything());
  });

  it("says when it could not be looked up, and asks again on request", async () => {
    mocks.resolveReferences.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ items: [{ kind: "project_file", id: "f1", available: false }] });
    const reference = { kind: "project_file" as const, id: "f1" };
    renderWithTooltips(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ReferencesProvider blocks={[block("b", "assetCard", { kind: "project_file", assetId: "f1" })]}>
          <MediaCard reference={reference} />
        </ReferencesProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Not available")).toBeTruthy();
  });

  it("is made of ids only, whatever was dragged", () => {
    expect(blockFor({ type: "file", projectId: "p", fileId: "f", isPicture: true, isNote: false })).toEqual({
      type: "assetCard",
      props: { kind: "project_file", assetId: "f" },
    });
    expect(blockFor({ type: "video", projectId: "p", deliverableId: "d", versionId: "v" })).toEqual({
      type: "videoEmbed",
      props: { deliverableId: "d", versionId: "v" },
    });
  });

  it("travels in a drag of its own type, never as text", () => {
    const held = new Map<string, string>();
    const transfer = { setData: (type: string, value: string) => held.set(type, value), getData: (type: string) => held.get(type) ?? "" } as unknown as DataTransfer;
    setMediaData(transfer, [{ type: "folder" }]);
    expect([...held.keys()]).toEqual([MEDIA_TYPE]);
    expect(readMedia(transfer)).toEqual([{ type: "folder" }]);
  });
});

describe("what a client reads", () => {
  const version: OutsideScriptVersion = {
    id: "v1",
    title: "Pilot",
    versionNumber: 1,
    reviewStatus: "awaiting_review",
    publishedAt: "2026-12-22T10:00:00Z",
    openRequest: null,
    _perm: { actions: ["view", "comment"] },
    content: [block("p", "paragraph", {}, words("Hello")), block("e", "videoEmbed", { deliverableId: "d", versionId: "x", title: "Internal name" })],
  };

  // Every status the server may send an outsider (`ClientReviewStatus` in @repo/authz).
  it.each([
    ["in_preparation", "In preparation"],
    ["awaiting_review", "In review"],
    ["changes_requested", "Changes requested"],
    ["approved", "Approved"],
    ["delivered", "Delivered"],
  ] as const)("lists a script that is %s", async (reviewStatus, label) => {
    mocks.listPortalScripts.mockResolvedValue({
      scripts: [{ id: "v1", title: "Pilot", project: null, versionNumber: 1, reviewStatus, publishedAt: "2026-12-22T10:00:00Z" }],
      nextCursor: null,
    });
    renderWithTooltips(
      <QueryClientProvider client={new QueryClient()}>
        <PortalScripts />
      </QueryClientProvider>,
    );
    expect(await screen.findByText(`v1 · ${label}`)).toBeTruthy();
  });

  it("names a video only from what they were given, and asks the studio for nothing", async () => {
    const onPost = vi.fn().mockResolvedValue(undefined);
    const { container } = renderWithTooltips(<OutsideScript version={version} videoOf={() => undefined} notes={[]} canComment onPost={onPost} />);
    expect(screen.getByText("Not available")).toBeTruthy();
    expect(container.textContent).not.toContain("Internal name");
    expect(mocks.resolveReferences).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Your comment"), { target: { value: "Nice" } });
    fireEvent.click(screen.getByRole("button", { name: "Post" }));
    await waitFor(() => expect(onPost).toHaveBeenCalledWith("Nice", null));
  });
});

describe("the numbers of a script", () => {
  it("counts one hook of several in the running time", () => {
    const said = words(Array(150).fill("word").join(" "));
    const hook = (id: string) => [block(id, "scriptSection", { title: `Hook ${id}` }), block(`${id}p`, "paragraph", {}, said)];
    expect(runningTime([...hook("a"), ...hook("b")]).total).toBe(60);
  });

  it("keeps a formula out of the shot list's file", () => {
    expect(shotCsv(shotList([block("s", "shotBlock", { shotNumber: "=1+1" }, words("@cmd"))]))).not.toMatch(/(^|,)"?[=@]/m);
  });

  it("says how many blocks the client will not see", () => {
    expect(strippedNotice(1)).toBe("1 block will not be shown to the client.");
    expect(strippedNotice(3)).toBe("3 blocks will not be shown to the client.");
  });
});
