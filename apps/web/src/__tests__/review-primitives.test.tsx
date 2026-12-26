import * as React from "react";
import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ActionButton } from "@/components/ui/action-button";
import { CommentComposer, type CommentComposerProps } from "@/components/ui/comment-composer";
import { ErrorState } from "@/components/ui/error-state";
import { VersionStack } from "@/components/ui/version-stack";
import { ApiClientError } from "@/lib/api-client";
import { disabledCopy, errorCopy, GENERIC_ERROR } from "@/lib/reason-copy";
import { renderWithTooltips } from "./render";

describe("reason copy", () => {
  it("never repeats a server message", () => {
    const secret = "relation \"comments\" does not exist";
    expect(errorCopy(new ApiClientError(500, "INTERNAL", secret))).toBe(GENERIC_ERROR);
    expect(errorCopy(new Error(secret))).toBe(GENERIC_ERROR);
    expect(errorCopy(new ApiClientError(409, "STALE_RESOURCE", secret))).toMatch(/latest/i);
    expect(errorCopy(new ApiClientError(403, "FORBIDDEN", secret, "read_only"))).toMatch(/read-only/i);
  });

  it("tells the person to reload when a list's cursor is refused", () => {
    expect(errorCopy(new ApiClientError(400, "INVALID_CURSOR", "Invalid pagination cursor."))).toBe(
      "This list changed. Reload and try again.",
    );
  });

  it("has copy for a disabled action, with a fallback by reason", () => {
    expect(disabledCopy("archive", "state")).toMatch(/archived/i);
    expect(disabledCopy("unarchive", "state")).toBe("This video is not archived.");
    expect(disabledCopy("something_new", "read_only")).toMatch(/read-only/i);
    expect(disabledCopy("something_new", "state")).toBeTruthy();
  });
});

describe("ActionButton", () => {
  const onPress = vi.fn();
  const button = (perm: { actions: string[]; denied?: Record<string, string> }, confirmLabel?: string) => (
    <ActionButton action="archive" perm={perm} confirmLabel={confirmLabel} onPress={onPress}>
      Archive
    </ActionButton>
  );

  it("is enabled when the action is allowed", () => {
    onPress.mockClear();
    renderWithTooltips(button({ actions: ["archive"] }));
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it.each(["state", "read_only"])("is shown disabled and explained for a %s denial", (reason) => {
    onPress.mockClear();
    renderWithTooltips(button({ actions: [], denied: { archive: reason } }, "Confirm archive"));
    const control = screen.getByRole("button", { name: "Archive" });
    expect(control.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(control);
    fireEvent.click(control);
    expect(onPress).not.toHaveBeenCalled();
  });

  it("renders nothing for a role that may never do it", () => {
    const { container } = renderWithTooltips(button({ actions: ["view"] }));
    expect(container.textContent).toBe("");
  });

  it("needs two presses with a confirm label, and Escape cancels", () => {
    onPress.mockClear();
    renderWithTooltips(button({ actions: ["archive"] }, "Confirm archive"));
    const control = screen.getByRole("button", { name: "Archive" });
    fireEvent.click(control);
    fireEvent.keyDown(control, { key: "Escape" });
    fireEvent.click(control);
    expect(onPress).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirm archive" }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});

describe("VersionStack", () => {
  const versions = [
    { id: "a", versionNumber: 1 },
    { id: "b", versionNumber: 2 },
  ];

  it("marks the latest and the superseded, newest first, and selects", () => {
    const onSelect = vi.fn();
    renderWithTooltips(<VersionStack versions={versions} currentId="b" onSelect={onSelect} />);
    const [newest, older] = screen.getAllByRole("button");
    expect(newest!.textContent).toBe("v2Latest");
    expect(older!.textContent).toBe("v1Superseded");
    expect(newest!.getAttribute("aria-current")).toBe("true");
    fireEvent.click(older!);
    expect(onSelect).toHaveBeenCalledWith("a");
  });

  it("is plain chips without a handler", () => {
    renderWithTooltips(<VersionStack versions={versions} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Latest")).toBeDefined();
  });
});

describe("CommentComposer", () => {
  const props = (over: Partial<CommentComposerProps> = {}): CommentComposerProps => ({
    frame: 24,
    timecode: (f) => `tc${f}`,
    canChooseAudience: true,
    onPost: vi.fn().mockResolvedValue(true),
    ...over,
  });
  const box = () => screen.getByRole("textbox");
  const type = (text: string) => fireEvent.change(box(), { target: { value: text } });
  const submit = async (name: string) => {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name }));
    });
  };

  it("starts Team only, and says so before anything reaches a client", async () => {
    const onPost = vi.fn().mockResolvedValue(true);
    renderWithTooltips(<CommentComposer {...props({ onPost })} />);
    expect(screen.getByRole("radio", { name: "Team only" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByText("Visible to client")).toBeNull();
    const frame = box().closest("form")!;
    expect(frame.className).not.toContain("border-status-info");

    type("Trim");
    await submit("Post note");
    expect(onPost).toHaveBeenLastCalledWith({ body: "Trim", frame: 24, visibility: "internal" });

    fireEvent.click(screen.getByRole("radio", { name: "Client can see" }));
    expect(screen.getByText("Visible to client")).toBeDefined();
    expect(frame.className).toContain("border-status-info");
    type("For you");
    await submit("Post to client");
    expect(onPost).toHaveBeenLastCalledWith({ body: "For you", frame: 24, visibility: "client" });
  });

  it("forgets the audience when the deliverable changes", () => {
    const view = renderWithTooltips(<CommentComposer key="d1" {...props()} />);
    fireEvent.click(screen.getByRole("radio", { name: "Client can see" }));
    view.rerender(<CommentComposer key="d2" {...props()} />);
    expect(screen.getByRole("radio", { name: "Team only" }).getAttribute("aria-checked")).toBe("true");
  });

  it("offers no audience control, and sends no visibility, without the permission", async () => {
    const onPost = vi.fn().mockResolvedValue(true);
    renderWithTooltips(<CommentComposer {...props({ canChooseAudience: false, onPost })} />);
    expect(screen.queryByRole("radiogroup")).toBeNull();
    type("Hello");
    await submit("Post note");
    expect(onPost.mock.calls[0]![0]).toEqual({ body: "Hello", frame: 24 });
  });

  it("freezes the pinned frame on focus, and can be unpinned", async () => {
    const onPost = vi.fn().mockResolvedValue(true);
    const onFocus = vi.fn();
    const view = renderWithTooltips(<CommentComposer {...props({ onPost, onFocus })} />);
    view.rerender(<CommentComposer {...props({ onPost, onFocus, frame: 30 })} />);
    expect(screen.getByRole("button", { name: /@ tc30/ })).toBeDefined();

    fireEvent.focus(box());
    expect(onFocus).toHaveBeenCalled();
    view.rerender(<CommentComposer {...props({ onPost, onFocus, frame: 90 })} />);
    expect(screen.getByRole("button", { name: /@ tc30/ })).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: /@ tc30/ }));
    type("Overall");
    await submit("Post note");
    expect(onPost).toHaveBeenLastCalledWith({ body: "Overall", frame: null, visibility: "internal" });
  });

  it("replies in the parent's thread with no control and no frame", async () => {
    const onPost = vi.fn().mockResolvedValue(true);
    renderWithTooltips(<CommentComposer {...props({ onPost, replyTo: { id: "c1", audience: "client" }, onCancelReply: vi.fn() })} />);
    expect(screen.getByText("Replying in Client thread")).toBeDefined();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    type("Done");
    await submit("Post reply");
    expect(onPost).toHaveBeenCalledWith({ body: "Done", frame: null, parentId: "c1" });
  });

  it("keeps the text when posting fails", async () => {
    renderWithTooltips(<CommentComposer {...props({ onPost: vi.fn().mockResolvedValue(false) })} />);
    type("Keep me");
    await submit("Post note");
    expect((box() as HTMLTextAreaElement).value).toBe("Keep me");
  });

  it("says that there is nothing to post, at the box, and stops saying so with the first letter", async () => {
    const onPost = vi.fn().mockResolvedValue(true);
    renderWithTooltips(<CommentComposer {...props({ onPost })} />);
    expect(screen.queryByRole("alert")).toBeNull();
    type("   ");
    await submit("Post note");
    expect(onPost).not.toHaveBeenCalled();
    const said = screen.getByRole("alert");
    expect(said.textContent).toBe("Write a note first.");
    expect(box().getAttribute("aria-invalid")).toBe("true");
    expect(box().getAttribute("aria-describedby")).toBe(said.id);
    expect(document.activeElement).toBe(box());
    type("Trim the end");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(box().hasAttribute("aria-invalid")).toBe(false);
    await submit("Post note");
    expect(onPost).toHaveBeenCalledTimes(1);
    // Empty again because it was posted, which is nothing to complain about.
    expect((box() as HTMLTextAreaElement).value).toBe("");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("explains why it is disabled", () => {
    const onPost = vi.fn();
    renderWithTooltips(<CommentComposer {...props({ onPost, disabledReason: "This workspace is read-only." })} />);
    type("x");
    const send = screen.getByRole("button", { name: "Post note" });
    expect(send.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(send);
    expect(onPost).not.toHaveBeenCalled();
  });
});

describe("ErrorState", () => {
  it("shows the message, retries, and the request id when there is one", () => {
    const onRetry = vi.fn();
    renderWithTooltips(<ErrorState message="Could not load this video." onRetry={onRetry} requestId="req-1" />);
    expect(screen.getByRole("alert").textContent).toContain("Could not load this video.");
    expect(screen.getByText(/req-1/)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalled();
  });
});
