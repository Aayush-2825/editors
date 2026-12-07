import { describe, expect, it } from "vitest";
import {
  businessHoursBetween,
  canManagePayouts,
  canRequestPayout,
  canSendEditorTip,
  canViewPayouts,
  escapeCsvCell,
  getDefaultDashboardLayoutForRole,
  puckDashboardLayoutSchema,
  toCsvString,
} from "./phase4.js";

describe("Phase 4 shared utilities & contracts", () => {
  it("computes businessHoursBetween across weekends and outside work hours", () => {
    // Friday 17:00 UTC to Monday 10:00 UTC = 1h (Fri 17-18) + 1h (Mon 9-10) = 2h
    const fri = new Date("2026-12-04T17:00:00Z");
    const mon = new Date("2026-12-07T10:00:00Z");
    expect(businessHoursBetween(fri, mon, { timeZone: "UTC" })).toBe(2);

    // Mon 09:00 UTC to Fri 18:00 UTC = 5 * 9h = 45h
    const monStart = new Date("2026-12-07T09:00:00Z");
    const friEnd = new Date("2026-12-11T18:00:00Z");
    expect(businessHoursBetween(monStart, friEnd, { timeZone: "UTC" })).toBe(45);
  });

  it("escapes CSV formula injection prefixes and quotes special characters", () => {
    expect(escapeCsvCell("=CMD()")).toBe("'=CMD()");
    expect(escapeCsvCell("+SUM(A1:A2)")).toBe("'+SUM(A1:A2)");
    expect(escapeCsvCell("-1+1")).toBe("'-1+1");
    expect(escapeCsvCell("@HYPERLINK")).toBe("'@HYPERLINK");
    expect(escapeCsvCell("\tcmd")).toBe("'\tcmd");
    expect(escapeCsvCell("\rcmd")).toBe('"\'\rcmd"');
    expect(escapeCsvCell('Cut "Final", v2')).toBe('"Cut ""Final"", v2"');

    const csv = toCsvString(["Name", "Formula"], [["Alice", "=1+1"]]);
    expect(csv).toBe("Name,Formula\r\nAlice,'=1+1");
  });

  it("enforces payout RBAC and validates role default Puck layouts", () => {
    expect(canViewPayouts("editor")).toBe(true);
    expect(canViewPayouts("agency_owner")).toBe(true);
    expect(canViewPayouts("project_manager")).toBe(true);
    expect(canViewPayouts("platform_admin")).toBe(false);
    expect(canViewPayouts("scriptwriter")).toBe(false);
    expect(canViewPayouts("client_reviewer")).toBe(false);

    expect(canManagePayouts("agency_owner")).toBe(true);
    expect(canManagePayouts("project_manager")).toBe(false);
    expect(canManagePayouts("platform_admin")).toBe(false);
    expect(canManagePayouts("editor")).toBe(false);

    expect(canSendEditorTip("agency_owner")).toBe(true);
    expect(canSendEditorTip("project_manager")).toBe(false);
    expect(canSendEditorTip("platform_admin")).toBe(false);
    expect(canSendEditorTip("editor")).toBe(false);

    expect(canRequestPayout("editor")).toBe(true);
    expect(canRequestPayout("agency_owner")).toBe(false);
    expect(canRequestPayout("project_manager")).toBe(false);
    expect(canRequestPayout("platform_admin")).toBe(false);

    const editorLayout = getDefaultDashboardLayoutForRole("editor");
    expect(() => puckDashboardLayoutSchema.parse(editorLayout)).not.toThrow();
    expect(editorLayout.content.some((w) => w.type === "editor_payouts")).toBe(
      true,
    );
  });
});
