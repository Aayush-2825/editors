/**
 * What Team and Home may decide by and show, read from their source: only actions that the
 * server lists for a workspace, never a role, and no address, rate or payout. `perm-reads`
 * looks at every screen, but not through a variable of another name; this looks at the names.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(import.meta.dirname, "..");
const AUTHZ = path.resolve(SRC, "../../../packages/authz/src");
const read = (file: string) => readFileSync(file, "utf8");
const sources = (folder: string) =>
  (readdirSync(path.join(SRC, folder), { recursive: true }) as string[])
    .map((file) => `${folder}/${file.replaceAll("\\", "/")}`)
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.|__tests__/.test(file));

const SCREENS = ["app/team", "components/team", "components/home"].flatMap(sources);

/** The quoted names of `workspace: [...]` in a constant of the authz source. */
function ofWorkspace(file: string, constant: string): string[] {
  const source = read(path.join(AUTHZ, file));
  const from = source.slice(source.search(new RegExp(`const ${constant}\\b`)));
  const list = /\bworkspace: \[([^\]]*)\]/.exec(from.slice(0, from.indexOf("\n}")))?.[1] ?? "";
  return [...list.matchAll(/"([a-z_]+)"/g)].map((match) => match[1]!);
}

/** Every string that is the name of an action of any kind, however it reaches a `_perm`. */
const ALL_ACTIONS = new Set(
  [...read(path.join(AUTHZ, "actions.ts")).matchAll(/"([a-z]+(?:_[a-z]+)+)"/g)].map((match) => match[1]!),
);
// Also a reason to refuse, which is what these files mean by it.
ALL_ACTIONS.delete("read_only");
const actionsIn = (source: string) =>
  [...source.matchAll(/"([a-z]+(?:_[a-z]+)+)"/g)].map((match) => match[1]!).filter((name) => ALL_ACTIONS.has(name));

describe("Team and Home", () => {
  const unlisted = ofWorkspace("allowed-actions.ts", "UNLISTED");
  const listed = new Set(ofWorkspace("actions.ts", "RESOURCE_ACTIONS").filter((action) => !unlisted.includes(action)));

  it("read only actions that the server lists for a workspace", () => {
    const reads = SCREENS.flatMap((file) => actionsIn(read(path.join(SRC, file))).map((action) => `${file}: ${action}`));
    expect(new Set(reads.map((entry) => entry.split(": ")[1]))).toEqual(
      new Set(["view_team", "manage_team", "grant_privileged_role", "view_team_workload", "view_billing", "view_payouts"]),
    );
    expect(reads.filter((entry) => !listed.has(entry.split(": ")[1]!))).toEqual([]);
  });

  it("never decide by the role of who is reading", () => {
    const wrong = SCREENS.filter((file) => /actor\??\.role|RoleHint|\bme\??\.role/.test(read(path.join(SRC, file))));
    expect(wrong).toEqual([]);
  });

  it("render no address, rate or payout of anybody", () => {
    // An invitation is sent again to its address, which is taken out of the row and not read off it.
    const wrong = SCREENS.filter((file) => /\.(email|contactEmail|rateCents|rateMode)\b/.test(read(path.join(SRC, file))));
    expect(wrong).toEqual([]);
  });
});
