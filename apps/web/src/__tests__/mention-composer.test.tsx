/** Naming people in a comment (P4-B2 on P4-B1's contract): the list, its keys, what is sent, what is shown. */
import * as React from "react";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { externalNotes, staffNotes } from "@/components/review/notes";
import { OutsideScript } from "@/components/review/script-outside";
import { DraftNotes, VersionNotes } from "@/components/scripts/script-notes";
import { TaskComments } from "@/components/tasks/task-comments";
import { CommentComposer } from "@/components/ui/comment-composer";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { MentionText } from "@/components/ui/mention-text";
import { ApiClientError, type ClientCommentRow, type VideoCommentRow } from "@/lib/api-client";
import { mentionAt, mentionedIds } from "@/lib/mentions";
import { toVersionNote, type OutsideScriptVersion } from "@/lib/script-wire";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  listMentionCandidates: vi.fn(),
  listScriptVersionComments: vi.fn(),
  createScriptVersionComment: vi.fn(),
  createScriptComment: vi.fn(),
  setCommentAudience: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  const api = Object.fromEntries(Object.entries(mocks).filter(([name]) => name !== "request" && name !== "toast"));
  return { ...actual, apiRequest: mocks.request, api: { ...actual.api, ...api } };
});
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: mocks.toast }) }));

const SAM = { userId: "u-sam", name: "Sam", role: "editor", kind: "team" as const };
const SAM_LEE = { userId: "u-lee", name: "Sam Lee", role: "manager", kind: "team" as const };
const REFUSED = new ApiClientError(422, "MENTION_NOT_VISIBLE", "raw server words");
const REFUSAL = "Someone you mentioned cannot see this comment. Remove the mention or change who can see it.";

beforeEach(() => {
  // The audience checkbox measures itself; jsdom has no ResizeObserver.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as typeof ResizeObserver;
  mocks.listMentionCandidates.mockResolvedValue({ candidates: [SAM, SAM_LEE] });
  mocks.listScriptVersionComments.mockResolvedValue({ comments: [], nextCursor: null });
  mocks.request.mockResolvedValue({ comments: [], nextCursor: null });
  mocks.createScriptVersionComment.mockResolvedValue({});
  mocks.createScriptComment.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

/** As typing does it: the words, and the caret after them. */
const type = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value, selectionStart: value.length, selectionEnd: value.length } });
const words = (box: HTMLElement) => (box as HTMLTextAreaElement).value;
const options = () => screen.queryAllByRole("option").map((option) => option.textContent);

describe("what counts as a mention", () => {
  it("begins at an @ that starts a word, not inside an address", () => {
    expect(mentionAt("hi @Sa", 6)).toEqual({ at: 3, query: "Sa" });
    expect(mentionAt("@", 1)).toEqual({ at: 0, query: "" });
    expect(mentionAt("mail a@b.test", 13)).toBeNull();
    expect(mentionAt("@ later", 7)).toBeNull();
    expect(mentionAt("@Sam\nnext", 9)).toBeNull();
  });

  it("is sent only for the names still in the words, the longer name first", () => {
    expect(mentionedIds("@Sam Lee look", [SAM, SAM_LEE])).toEqual(["u-lee"]);
    expect(mentionedIds("@Sam Lee and @Sam", [SAM, SAM_LEE])).toEqual(["u-lee", "u-sam"]);
    expect(mentionedIds("@Samuel", [SAM])).toEqual([]);
    expect(mentionedIds("taken out again", [SAM])).toEqual([]);
  });
});

describe("the list in a composer", () => {
  const onPost = vi.fn();
  const escaped = vi.fn();
  const open = (props: Partial<React.ComponentProps<typeof CommentComposer>> = {}) => {
    onPost.mockReset().mockResolvedValue(true);
    escaped.mockReset();
    renderWithTooltips(
      <div onKeyDown={(event) => event.key === "Escape" && escaped()}>
        <CommentComposer frame={0} timecode={String} canChooseAudience mentionIn={{ kind: "video", id: "v1" }} onPost={onPost} {...props} />
      </div>,
    );
    return screen.getByRole("textbox", { name: "Note" });
  };

  it("asks for this video and this audience, and names whom the typed start fits", async () => {
    const box = open();
    type(box, "@sam l");
    await waitFor(() => expect(options()).toEqual(["Sam Lee"]));
    expect(mocks.listMentionCandidates).toHaveBeenLastCalledWith({ kind: "video", id: "v1" }, "internal", "sam l", expect.anything());
    fireEvent.click(screen.getByText("Client can see"));
    await waitFor(() => expect(mocks.listMentionCandidates).toHaveBeenLastCalledWith({ kind: "video", id: "v1" }, "client", "sam l", expect.anything()));
  });

  it("is walked with the arrows and taken with Enter or Tab", async () => {
    const box = open();
    type(box, "cc @");
    await waitFor(() => expect(options()).toEqual(["Sam", "Sam Lee"]));
    const selected = () => screen.getByRole("option", { selected: true }).textContent;
    expect(selected()).toBe("Sam");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(selected()).toBe("Sam Lee");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(selected()).toBe("Sam");
    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect(box.getAttribute("aria-activedescendant")).toBe(screen.getByRole("option", { selected: true }).id);
    fireEvent.keyDown(box, { key: "Enter" });
    expect(words(box)).toBe("cc @Sam Lee ");
    expect(screen.queryByRole("listbox")).toBeNull();

    type(box, "cc @Sam Lee @");
    await screen.findByRole("listbox");
    fireEvent.keyDown(box, { key: "Tab" });
    expect(words(box)).toBe("cc @Sam Lee @Sam ");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("closes on Escape, which goes no further", async () => {
    const box = open();
    type(box, "@Sa");
    await screen.findByRole("listbox");
    fireEvent.keyDown(box, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(escaped).not.toHaveBeenCalled();
    type(box, "@Sam");
    expect(screen.queryByRole("listbox")).toBeNull();
    type(box, "@Sam and @");
    expect(await screen.findByRole("listbox")).toBeTruthy();
  });

  it("is taken with the pointer, on rows tall enough for a finger, and sends who was named by id", async () => {
    const box = open();
    type(box, "@");
    const row = await screen.findByRole("option", { name: "Sam Lee" });
    expect(row.className).toContain("min-h-11");
    fireEvent.click(row);
    type(box, "@Sam Lee see this");
    fireEvent.click(screen.getByRole("button", { name: "Post note" }));
    await waitFor(() => expect(onPost).toHaveBeenCalled());
    expect(onPost.mock.calls[0]![0]).toMatchObject({ body: "@Sam Lee see this", mentions: ["u-lee"] });
  });

  it("sends no mentions for a name that was taken out", async () => {
    const box = open();
    type(box, "@");
    fireEvent.click(await screen.findByRole("option", { name: "Sam" }));
    type(box, "never mind");
    fireEvent.click(screen.getByRole("button", { name: "Post note" }));
    await waitFor(() => expect(onPost).toHaveBeenCalled());
    expect(onPost.mock.calls[0]![0]).not.toHaveProperty("mentions");
  });

  it("stops offering at the server's limit of twenty", async () => {
    const team = Array.from({ length: 21 }, (_, i) => ({ ...SAM, userId: `u${i}`, name: `P${String(i).padStart(2, "0")}` }));
    mocks.listMentionCandidates.mockResolvedValue({ candidates: team });
    const box = open();
    for (const person of team.slice(0, 20)) {
      type(box, `${words(box)}@`);
      fireEvent.click(await screen.findByRole("option", { name: person.name }));
    }
    type(box, `${words(box)}@`);
    expect(await screen.findByText("A comment can name up to 20 people.")).toBeTruthy();
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("keeps the words and says why when a name may not see the note", async () => {
    const box = open();
    onPost.mockResolvedValue(REFUSAL);
    type(box, "@Sam hello");
    fireEvent.click(screen.getByRole("button", { name: "Post note" }));
    expect((await screen.findByRole("alert")).textContent).toBe(REFUSAL);
    expect(words(box)).toBe("@Sam hello");
    // It was about who would read it.
    fireEvent.click(screen.getByText("Client can see"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says when the list cannot be loaded", async () => {
    mocks.listMentionCandidates.mockRejectedValue(new Error("offline"));
    type(open(), "@");
    expect(await screen.findByText("Could not load who can be mentioned.")).toBeTruthy();
  });
});

describe("a task, a draft and a version", () => {
  it("names people on a task, and shows the refusal beside the words", async () => {
    renderWithTooltips(<TaskComments taskId="t1" />);
    const box = await screen.findByRole("textbox", { name: "Comment" });
    type(box, "@");
    fireEvent.click(await screen.findByRole("option", { name: "Sam" }));
    mocks.request.mockRejectedValueOnce(REFUSED);
    fireEvent.click(screen.getByRole("button", { name: "Post comment" }));
    expect((await screen.findByRole("alert")).textContent).toBe(REFUSAL);
    expect(words(box)).toBe("@Sam ");
    expect(JSON.parse(mocks.request.mock.calls.at(-1)![1].body as string)).toEqual({ body: "@Sam", mentions: ["u-sam"] });
    expect(mocks.listMentionCandidates).toHaveBeenLastCalledWith({ kind: "task", id: "t1" }, "internal", "", expect.anything());
  });

  // A dialog hears Escape before the box does, unless the list takes it first.
  it("closes the list, not the panel around it, on Escape", async () => {
    const onOpenChange = vi.fn();
    renderWithTooltips(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent flat title="Task">
          <TaskComments taskId="t1" />
        </DialogContent>
      </Dialog>,
    );
    const box = await screen.findByRole("textbox", { name: "Comment" });
    box.focus();
    type(box, "@");
    await screen.findByRole("listbox");
    fireEvent.keyDown(box, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: "Escape" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("names people beside a draft, and shows the refusal there", async () => {
    mocks.createScriptComment.mockRejectedValue(REFUSED);
    renderWithTooltips(
      <DraftNotes scriptId="s1" notes={[]} blocks={[]} selectedBlockId="b1" perm={{ actions: ["comment_internal"] }} onShow={() => {}} refresh={async () => {}} />,
    );
    const box = screen.getByRole("textbox", { name: "Comment on the selected block" });
    type(box, "@");
    fireEvent.click(await screen.findByRole("option", { name: "Sam" }));
    fireEvent.click(screen.getByRole("button", { name: "Post" }));
    expect((await screen.findByRole("alert")).textContent).toBe(REFUSAL);
    expect(mocks.createScriptComment).toHaveBeenCalledWith("s1", "b1", "@Sam", ["u-sam"]);
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(words(box)).toBe("@Sam ");
  });

  it("names people on a version, for the audience being written to", async () => {
    renderWithTooltips(<VersionNotes versionId="v1" content={[]} perm={{ actions: ["comment_internal", "comment_client"] }} />);
    const box = await screen.findByRole("textbox", { name: "Comment on this version" });
    type(box, "@");
    fireEvent.click(await screen.findByRole("option", { name: "Sam" }));
    mocks.createScriptVersionComment.mockRejectedValueOnce(REFUSED);
    fireEvent.click(screen.getByRole("button", { name: "Post" }));
    expect((await screen.findByRole("alert")).textContent).toBe(REFUSAL);
    fireEvent.click(screen.getByRole("button", { name: "Post" }));
    await waitFor(() => expect(mocks.createScriptVersionComment).toHaveBeenCalledTimes(2));
    expect(mocks.createScriptVersionComment).toHaveBeenLastCalledWith("v1", { body: "@Sam", blockId: null, visibility: "internal", mentions: ["u-sam"] });
    expect(mocks.listMentionCandidates).toHaveBeenLastCalledWith({ kind: "script_version", id: "v1" }, "internal", "", expect.anything());
  });

  it("says whom a note names when it cannot be shown to the client", async () => {
    mocks.listScriptVersionComments.mockResolvedValue({
      comments: [
        {
          id: "n1",
          parentId: null,
          blockId: null,
          authorDisplayName: "Priya",
          body: "@Sam check",
          visibility: "internal",
          resolvedAt: null,
          createdAt: "2026-12-27T10:00:00Z",
          mentions: [{ userId: "u-sam", name: "Sam" }],
          _perm: { actions: ["change_audience"] },
        },
      ],
      nextCursor: null,
    });
    mocks.setCommentAudience.mockRejectedValue(REFUSED);
    renderWithTooltips(<VersionNotes versionId="v1" content={[]} perm={{ actions: ["comment_internal", "comment_client"] }} />);
    fireEvent.click(await screen.findByRole("button", { name: "Show to client" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Show to client" }).at(-1)!);
    expect((await screen.findByRole("alert")).textContent).toBe("This note names Sam. Someone it names cannot see it as a client note, so it stays with the team.");
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("outside the team", () => {
  const version: OutsideScriptVersion = {
    id: "v1",
    title: "Pilot",
    versionNumber: 1,
    reviewStatus: "awaiting_review",
    publishedAt: "2026-12-22T10:00:00Z",
    openRequest: null,
    content: [],
    _perm: { actions: ["view", "comment"] },
  };

  it("lets a client name people, shows names only, and words a refusal for them", async () => {
    const onPost = vi.fn().mockRejectedValue(REFUSED);
    const { container } = renderWithTooltips(
      <OutsideScript version={version} videoOf={() => undefined} notes={[]} canComment mentionIn={{ kind: "script_version", id: "v1" }} onPost={onPost} />,
    );
    type(screen.getByRole("textbox", { name: "Your comment" }), "@");
    const row = await screen.findByRole("option", { name: "Sam" });
    expect(container.innerHTML).not.toContain("u-sam");
    expect(container.textContent).not.toContain("editor");
    fireEvent.click(row);
    fireEvent.click(screen.getByRole("button", { name: "Post" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Someone you mentioned cannot see this comment.");
    expect(onPost).toHaveBeenCalledWith("@Sam", null, ["u-sam"]);
  });

  it("offers a guest no list", () => {
    renderWithTooltips(<OutsideScript version={version} videoOf={() => undefined} notes={[]} canComment onPost={vi.fn()} />);
    type(screen.getByRole("textbox", { name: "Your comment" }), "@Sa");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(mocks.listMentionCandidates).not.toHaveBeenCalled();
  });
});

describe("a mention once posted", () => {
  it("is marked in the words, by name", () => {
    const { container } = renderWithTooltips(
      <p>
        <MentionText text="@Sam Lee and @Sam, not a@Sam.test or @Samuel" mentions={[{ name: "Sam" }, { name: "Sam Lee" }]} />
      </p>,
    );
    expect([...container.querySelectorAll("[data-mention]")].map((node) => node.textContent)).toEqual(["@Sam Lee", "@Sam"]);
    expect(container.textContent).toBe("@Sam Lee and @Sam, not a@Sam.test or @Samuel");
  });

  it("comes with a note from either projection", () => {
    const mentions = [{ name: "Sam" }];
    expect(externalNotes([{ id: "c", parentId: null, frame: null, plainText: "@Sam", author: { name: "A" }, mentions } as unknown as ClientCommentRow])[0]!.mentions).toEqual(mentions);
    expect(staffNotes([{ id: "c", body: "@Sam", mentions } as unknown as VideoCommentRow])[0]!.mentions).toEqual(mentions);
    expect(toVersionNote({ id: "c", parentId: null, blockId: null, body: "@Sam", resolvedAt: null, createdAt: "", mentions }).mentions).toEqual(mentions);
  });
});
