import { describe, expect, it } from "vitest";
import { shownName } from "./mention-candidates.js";

describe("a name shown to someone", () => {
  it.each([
    ["pm2@internal", "pm2"],
    ["alice@localhost", "alice"],
    ["Alice (alice@starship.test)", "Alice (alice)"],
    ["a@b@c", "a"],
    ["Sam @ Studio", "Sam @ Studio"],
    ["@sam", "@sam"],
    ["Asha Rao", "Asha Rao"],
  ])("%s reads %s", (name, shown) => {
    expect(shownName(name)).toBe(shown);
  });
});
