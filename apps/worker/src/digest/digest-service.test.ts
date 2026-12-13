import { describe, expect, it } from "vitest";
import { renderDigestEmail } from "./digest-service.js";

describe("renderDigestEmail", () => {
  it("lists every deadline with its project and due date", () => {
    const rendered = renderDigestEmail({
      userId: "user_1",
      email: "editor@example.test",
      name: "Avery Editor",
      workspaceId: "ws_1",
      workspaceName: "North Coast Studio",
      lines: [
        {
          label: "North Coast launch",
          title: "Colour pass",
          dueAt: new Date("2026-11-30T09:00:00.000Z"),
          overdue: false,
        },
        {
          label: "North Coast launch",
          title: "Captions",
          dueAt: new Date("2026-11-28T09:00:00.000Z"),
          overdue: true,
        },
      ],
    });

    expect(rendered.subject).toContain("2 deadlines");
    expect(rendered.text).toContain("Colour pass");
    expect(rendered.text).toContain("Overdue".toLowerCase());
    expect(rendered.html).toContain("Colour pass");
  });

  it("escapes user supplied task titles", () => {
    const rendered = renderDigestEmail({
      userId: "user_2",
      email: "editor@example.test",
      name: "<script>alert(1)</script>",
      workspaceId: "ws_1",
      workspaceName: "North Coast Studio",
      lines: [
        {
          label: "Project & Co",
          title: "<img src=x onerror=alert(1)>",
          dueAt: null,
          overdue: false,
        },
      ],
    });

    expect(rendered.html).not.toContain("<img src=x");
    expect(rendered.html).toContain("&lt;img src=x");
    expect(rendered.html).not.toContain("<script>");
  });
});
