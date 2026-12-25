/** Puck and the routes of the first dashboard were taken out with the old Home (P3-B2b). */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(file, "utf8");
const sources = (folder: string) =>
  (readdirSync(path.join(SRC, folder), { recursive: true }) as string[])
    .map((file) => `${folder}/${file.replaceAll("\\", "/")}`)
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\./.test(file));

describe("what was replaced", () => {
  const web = ["app", "components", "lib"].flatMap(sources);

  it("the old workload and dashboard routes are asked by nobody", () => {
    expect(web.filter((file) => /workspace\/(workload|dashboard)\b/.test(read(path.join(SRC, file))))).toEqual([]);
  });

  it("Puck is gone, and what it brought", () => {
    expect(web.filter((file) => /puck/i.test(read(path.join(SRC, file))))).toEqual([]);
    expect(read(path.join(SRC, "../package.json"))).not.toMatch(/puck/i);
    expect(read(path.resolve(SRC, "../../../pnpm-lock.yaml"))).not.toMatch(/puckeditor/);
  });
});
