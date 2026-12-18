import { describe, expect, it } from "vitest";
import { formatSummary, parseReplayArgs } from "./events-replay.js";

describe("events:replay arguments", () => {
  it("parses every option", () => {
    const args = parseReplayArgs([
      "--consumer", "inbox", "--from", "2026-01-01T00:00:00Z", "--to", "2026-02-01", "--workspace", "studio-a", "--include-dead", "--dry-run",
    ]);
    expect(args).toMatchObject({ consumer: "inbox", workspace: "studio-a", includeDead: true, dryRun: true });
    expect(args.from.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(args.to?.toISOString()).toBe("2026-02-01T00:00:00.000Z");
  });

  it("ignores the separator pnpm forwards before the flags", () => {
    const flags = ["--consumer", "inbox", "--from", "2026-12-01T00:00:00Z", "--dry-run"];
    expect(parseReplayArgs(["--", ...flags])).toEqual(parseReplayArgs(flags));
    expect(parseReplayArgs(["--", ...flags])).toMatchObject({ consumer: "inbox", dryRun: true });
  });

  it("defaults the flags off", () => {
    const args = parseReplayArgs(["--consumer", "email", "--from", "2026-01-01"]);
    expect(args).toMatchObject({ includeDead: false, dryRun: false, to: undefined, workspace: undefined });
  });

  it.each([
    [["--from", "2026-01-01"], /--consumer must be one of/],
    [["--consumer", "nope", "--from", "2026-01-01"], /--consumer must be one of/],
    [["--consumer", "inbox"], /--from is required/],
    [["--consumer", "inbox", "--from", "yesterday"], /must be an ISO date/],
    [["--consumer", "inbox", "--from", "2026-02-01", "--to", "2026-01-01"], /--to is before --from/],
  ])("refuses %j", (argv, message) => {
    expect(() => parseReplayArgs(argv)).toThrow(message);
  });

  it("describes a dry run in the conditional", () => {
    const args = parseReplayArgs(["--consumer", "inbox", "--from", "2026-01-01", "--dry-run"]);
    const text = formatSummary(args, { considered: 3, retried: 1, readded: 2, inFlight: 0, revived: 0, skippedLegacy: 0, skippedPoison: 0, dryRun: true });
    expect(text).toContain("dry run");
    expect(text).toContain("would retry 1");
  });
});
