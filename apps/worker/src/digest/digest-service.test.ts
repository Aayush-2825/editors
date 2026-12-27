import { describe, expect, it } from "vitest";
import { renderDigestEmail } from "./digest-service.js";

const digest = { workspaceId: "ws_1", workspaceName: "North Coast Studio", userId: "user_1", email: "editor@example.test", name: "Avery Editor" };

describe("renderDigestEmail", () => {
  it("lists each line under its heading, and no empty heading", () => {
    const rendered = renderDigestEmail({
      ...digest,
      lines: [
        { section: "tasks", text: "Overdue: Captions (Launch)" },
        { section: "reviews", text: "Hero v2" },
      ],
    });

    expect(rendered.subject).toContain("2 items");
    expect(rendered.text.indexOf("Reviews waiting for you")).toBeLessThan(rendered.text.indexOf("Due today and overdue"));
    expect(rendered.text).toContain("- Overdue: Captions (Launch)");
    expect(rendered.html).toContain("Hero v2");
    expect(rendered.text).not.toContain("Unread mentions");
  });

  it("escapes what people wrote", () => {
    const rendered = renderDigestEmail({ ...digest, name: "<script>alert(1)</script>", lines: [{ section: "mentions", text: "<img src=x onerror=alert(1)>" }] });

    expect(rendered.html).not.toContain("<img src=x");
    expect(rendered.html).toContain("&lt;img src=x");
    expect(rendered.html).not.toContain("<script>");
  });
});
