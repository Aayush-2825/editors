import { describe, expect, it } from "vitest";
import { sweepWorkspaces } from "./status-sweep.js";

describe("the status sweep", () => {
  it("goes on to the others when one workspace cannot be read, and says which", async () => {
    const applied: string[] = [];
    const failed: [string, string][] = [];
    await sweepWorkspaces(
      ["a", "bad", "c"],
      async (id) => {
        if (id === "bad") throw new Error("no connection");
        applied.push(id);
      },
      (id, error) => failed.push([id, (error as Error).message]),
    );
    expect(applied).toEqual(["a", "c"]);
    expect(failed).toEqual([["bad", "no connection"]]);
  });
});
