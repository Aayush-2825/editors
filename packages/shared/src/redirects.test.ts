import { describe, expect, it } from "vitest";
import { safeRedirectPath } from "./redirects.js";

describe("safeRedirectPath", () => {
  it.each([
    ["a backslash read as a slash", "/\\evil.com"],
    ["a leading backslash", "\\evil.com"],
    ["two backslashes", "\\\\evil.com"],
    ["an encoded backslash", "/%5cevil.com"],
    ["an encoded backslash in capitals", "/%5Cevil.com"],
    ["a backslash further on", "/projects\\..\\evil"],
    ["another host", "//evil.com"],
    ["another host, encoded", "/%2fevil.com"],
    ["another host behind a dot segment", "/.//evil.com"],
    ["another host behind a parent segment", "/a/..//evil.com"],
    ["another host behind an encoded dot segment", "/%2e//evil.com"],
    ["a tab the browser drops", "/\t/evil.com"],
    ["a line feed the browser drops", "/\n/evil.com"],
    ["a carriage return in a header", "/a\r\nSet-Cookie: x=1"],
    ["an encoded line feed", "/%0a/evil.com"],
    ["a null character", "/\u0000"],
    ["a full address", "https://evil.com"],
    ["a script", "javascript:alert(1)"],
    ["a name without a slash", "evil.com"],
    ["a broken escape", "/%zz"],
    ["nothing", ""],
    ["null", null],
    ["undefined", undefined],
  ])("refuses %s", (_label, raw) => {
    expect(safeRedirectPath(raw)).toBeNull();
  });

  it.each([
    "/",
    "/portal",
    "/auth/workspaces",
    "/projects/p1/videos/v1?t=12.5#comment-3",
    "/search?q=50%25&next=https%3A%2F%2Fexample.com",
    "/accept-invite?id=a%2Fb",
    "/clients/caf%C3%A9",
  ])("keeps %s", (path) => {
    expect(safeRedirectPath(path)).toBe(path);
  });

  it("drops the spaces around a path", () => {
    expect(safeRedirectPath("  /portal ")).toBe("/portal");
  });
});
