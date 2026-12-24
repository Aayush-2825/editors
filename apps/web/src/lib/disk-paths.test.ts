import { describe, expect, it } from "vitest";
import { diskName, diskPaths } from "./disk-paths";

const paths = (...files: [id: string, path: string][]) =>
  Object.fromEntries([...diskPaths(files.map(([id, path]) => ({ id, path })))].map(([id, parts]) => [id, parts.join("/")]));

describe("a name on disk", () => {
  it.each([
    [`a"b*c?d<e>f|g:h.mov`, "a_b_c_d_e_f_g_h.mov"],
    ["back\\slash.mov", "back_slash.mov"],
    ["  Day 1. ", "Day 1"],
    ["...hidden", "hidden"],
    ["Scene 4...", "Scene 4"],
    ["line\nbreak\u202Egpj.mov", "linebreakgpj.mov"],
    ["CON", "_CON"],
    ["nul.txt", "_nul.txt"],
    ["COM1.mov", "_COM1.mov"],
    ["Console.mov", "Console.mov"],
    [" . ", "file"],
    ["दिन १.mov", "दिन १.mov"],
    ["👩‍💻.png", "👩‍💻.png"],
  ])("%j becomes %j", (name, onDisk) => {
    expect(diskName(name)).toBe(onDisk);
  });
});

describe("the paths of a folder", () => {
  it("keeps them as they are, folders and all", () => {
    expect(paths(["1", "A001.mov"], ["2", "Drone/Best/A001.mov"])).toEqual({ "1": "A001.mov", "2": "Drone/Best/A001.mov" });
  });

  it("gives two files of one path two names: the later one gets the end of its id", () => {
    const files: [string, string][] = [
      ["0192-aaaaaa-111111", "Day 1/A001.mov"],
      ["0192-aaaaaa-222222", "Day 1/A001.mov"],
      ["0192-aaaaaa-333333", "Day 1/README"],
      ["0192-aaaaaa-444444", "Day 1/README"],
    ];
    const expected = {
      "0192-aaaaaa-111111": "Day 1/A001.mov",
      "0192-aaaaaa-222222": "Day 1/A001 (222222).mov",
      "0192-aaaaaa-333333": "Day 1/README",
      "0192-aaaaaa-444444": "Day 1/README (444444)",
    };
    expect(paths(...files)).toEqual(expected);
    expect(paths(...files)).toEqual(expected);
  });

  it("sees a clash that only the disk has: capitals, accents, and names made the same by cleaning", () => {
    expect(
      paths(["id-000001", "a.mov"], ["id-000002", "A.MOV"], ["id-000003", "\u00e9.mov"], ["id-000004", "e\u0301.mov"], ["id-000005", "x:y.mov"], ["id-000006", "x?y.mov"]),
    ).toEqual({
      "id-000001": "a.mov",
      "id-000002": "A (000002).MOV",
      "id-000003": "\u00e9.mov",
      "id-000004": "e\u0301 (000004).mov",
      "id-000005": "x_y.mov",
      "id-000006": "x_y (000006).mov",
    });
  });

  it("never takes the name of another file, nor of a folder, to get out of a clash", () => {
    expect(paths(["id-000001", "a.mov"], ["id-000002", "a.mov"], ["id-000003", "a (000002).mov"])).toEqual({
      "id-000001": "a.mov",
      "id-000002": "a (id000002).mov",
      "id-000003": "a (000002).mov",
    });
    expect(paths(["id-000001", "Day 1"], ["id-000002", "Day 1/a.mov"])).toEqual({
      "id-000001": "Day 1 (000001)",
      "id-000002": "Day 1/a.mov",
    });
  });

  it("gives every file a name of its own, however alike they are", () => {
    const files = Array.from({ length: 300 }, (_, index) => ({ id: `same-end-${index}-000000`, path: "a.mov" }));
    const names = [...diskPaths(files).values()].map((parts) => parts.join("/").toLowerCase());
    expect(new Set(names).size).toBe(300);
  });
});
