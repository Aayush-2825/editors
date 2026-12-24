import { describe, expect, it } from "vitest";
import { teamCsv } from "./team-csv.js";

const person = {
  name: "=cmd()",
  role: "editor",
  inProgress: 1,
  inReview: 0,
  overdue: 0,
  dueSoon: 0,
  deliveredThisWeek: 0,
  workload: 1,
  lastActivityAt: null,
  inactive: false,
};

describe("teamCsv", () => {
  it("escapes a formula in a name", () => {
    expect(teamCsv([person], 10)).toContain("\r\n'=cmd(),editor,");
  });

  it("stops at its limit and says so in the file", () => {
    const csv = teamCsv([person, person, person], 2);
    expect(csv.split("\r\n")).toHaveLength(4);
    expect(csv).toContain("Only the first 2 people are included.");
    expect(teamCsv([person, person], 2)).not.toContain("Only the first");
  });
});
