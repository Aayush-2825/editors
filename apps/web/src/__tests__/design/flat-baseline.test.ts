import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import current from "../../../eslint/flat-baseline.json";

/**
 * The files that had boxes on the day the rule was added (P1-B0), and how many.
 * Never edit this: it is what the list is measured against. When a screen moves to
 * the flat style, change eslint/flat-baseline.json only.
 */
const ORIGINAL: Record<string, number> = {
  "src/app/accept-invite/page.tsx": 1,
  "src/app/admin/page.tsx": 9,
  "src/app/billing/page.tsx": 7,
  "src/app/chat/page.tsx": 20,
  "src/app/guides/page.tsx": 8,
  "src/app/library/page.tsx": 11,
  "src/app/portal/page.tsx": 8,
  "src/app/review/page.tsx": 8,
  "src/app/scripts/[scriptId]/page.tsx": 10,
  "src/app/scripts/page.tsx": 10,
  "src/app/share/[token]/page.tsx": 1,
  "src/app/team/page.tsx": 9,
  "src/components/auth/auth-card.tsx": 1,
  "src/components/auth/auth-parts.tsx": 2,
  "src/components/auth/sign-in-form.tsx": 3,
  "src/components/auth/svg-reel.tsx": 2,
  "src/components/auth/workspace-picker.tsx": 1,
  "src/components/dashboard/studio-puck-dashboard.tsx": 3,
  "src/components/design-board/design-board-client.tsx": 16,
  "src/components/design/design-preview.tsx": 3,
  "src/components/home/workspace-home-client.tsx": 11,
  "src/components/projects/access-requests-panel.tsx": 1,
  "src/components/projects/projects-directory-client.tsx": 3,
  "src/components/projects/request-access-state.tsx": 1,
  "src/components/review/comment-thread.tsx": 2,
  "src/components/review/review-player.tsx": 1,
  "src/components/review/review-surface.tsx": 3,
  "src/components/review/versions-tab.tsx": 1,
  "src/components/scripts/script-blocknote-editor.tsx": 10,
  "src/components/settings/notification-settings-client.tsx": 1,
  "src/components/settings/security-settings-client.tsx": 5,
  "src/components/shell/context-panel.tsx": 1,
  "src/components/shell/menu.tsx": 2,
  "src/components/shell/platform-shell.tsx": 1,
  "src/components/shell/rail.tsx": 1,
  "src/components/studio/app-studio-frame.tsx": 3,
  "src/components/ui/card.tsx": 4,
  "src/components/ui/comment-composer.tsx": 2,
  "src/components/ui/data-table.tsx": 2,
  "src/components/ui/dialog.tsx": 2,
  "src/components/ui/empty-state.tsx": 1,
  "src/components/ui/error-state.tsx": 1,
  "src/components/ui/input.tsx": 1,
  "src/components/ui/skeleton.tsx": 1,
  "src/components/ui/thumbnail-frame.tsx": 1,
  "src/components/ui/toast.tsx": 1,
  "src/components/ui/tooltip.tsx": 1,
};

/** Why `list` is not a shrunken `ORIGINAL`; empty when it is. */
const growth = (list: Record<string, number>) =>
  Object.entries(list).flatMap(([file, count]) => {
    const before = ORIGINAL[file];
    if (before === undefined) return [`${file} was added`];
    return count > before ? [`${file} went from ${before} to ${count}`] : [];
  });

describe("the flat-layout baseline may only shrink (DESIGN_SYSTEM 12.6)", () => {
  it("has no file and no number that the original did not have", () => {
    expect(growth(current)).toEqual([]);
  });

  it("notices an added file and a raised number, and allows a removed one", () => {
    expect(growth({ ...current, "src/components/new.tsx": 1 })).toEqual(["src/components/new.tsx was added"]);
    expect(growth({ "src/app/chat/page.tsx": 21 })).toEqual(["src/app/chat/page.tsx went from 20 to 21"]);
    expect(growth({ "src/app/chat/page.tsx": 3 })).toEqual([]);
  });

  it("lists only files that exist", () => {
    const root = path.resolve(import.meta.dirname, "../../..");
    expect(Object.keys(current).filter((file) => !existsSync(path.join(root, file)))).toEqual([]);
  });
});
