/** Which of the annotation layer goes out, by its boxes alone (OV-API-SPEC §6). */
import { describe, expect, it } from "vitest";
import { annotationsOf, annotationWire, type AnnotationSources } from "./lib/canvas-annotations.js";

const card = (id: string, x: number, y: number, width = 100, height = 100) => ({ id, x, y, width, height });
const section = (id: string, x: number, y: number, width: number, height: number) => ({ ...card(id, x, y, width, height), title: id, tone: "neutral" as const });
const text = (words: string, x = 0, y = 0) => ({ kind: "text", color: "ink" as const, strokeWidth: "thin" as const, geometry: { x, y, text: words } });
const line = (strokeWidth: "thin" | "thick", y = 0) => ({ kind: "line", color: "ink" as const, strokeWidth, geometry: { from: [0, y], to: [200, y] } });
const layer = (over: Partial<AnnotationSources>) => annotationsOf({ kept: [], dropped: [], origin: { left: 0, top: 0 }, sections: [], edges: [], shapes: [], ...over });

describe("a section that does not go out", () => {
  it("takes with it what lies in it, and what lies in a section that goes with it", () => {
    const { rows, leftOut } = layer({
      dropped: [card("note", 0, 0)],
      // The inner one is met first, so that it is only dropped on a second look.
      sections: [section("inner", 300, 300, 400, 400), section("outer", -50, -50, 400, 400), section("apart", 5000, 5000, 100, 100)],
      shapes: [text("deep inside", 500, 500), text("apart", 9000, 9000)],
    });
    expect(rows.map((row) => row.text)).toEqual(["apart", "apart"]);
    expect(leftOut).toBe(3);
  });

  it("takes them on a read too, when a card under it is no longer shown", () => {
    const { rows } = layer({
      kept: [card("video", 0, 0), card("other", 3000, 0)],
      sections: [section("inner", 400, 400, 200, 200), section("round the video", -50, -50, 500, 500)],
      shapes: [text("caption", 450, 450), text("elsewhere", 2000, 2000)],
    });
    expect(annotationWire(rows, new Map([[1, 0]])).map((one) => "text" in one && one.text)).toEqual(["elsewhere"]);
    expect(annotationWire(rows, new Map([[0, 0], [1, 1]]))).toHaveLength(4);
  });
});

describe("a full board of sections", () => {
  it("follows a chain of 1,999 touching sections through 5,000 drawings without stalling", () => {
    const at = (x: number, y: number) => ({ kind: "line", color: "ink" as const, strokeWidth: "thin" as const, geometry: { from: [x, y], to: [x + 10, y] } });
    // Listed from the far end of the chain, so that each pass in list order would find one more.
    const sections = Array.from({ length: 1999 }, (_, n) => section(`s${1998 - n}`, (1998 - n) * 100, 0, 100, 100));
    // The far note widens what the hidden boxes span, so that the drawings kept are compared with them all.
    const dropped = [card("note", -100, 0), card("far note", 0, 100_000)];
    const shapes = [...Array.from({ length: 2500 }, (_, n) => at(n * 70, 50)), ...Array.from({ length: 2500 }, (_, n) => at(n * 70, 50_000))];
    const began = performance.now();
    const { rows, leftOut } = layer({ dropped, sections, shapes });
    const took = performance.now() - began;
    expect(leftOut).toBe(1999 + 2500);
    expect(rows).toHaveLength(2500);
    expect(rows.every((row) => row.kind === "line" && (row.geometry.from as number[])[1] === 50_000)).toBe(true);
    expect(took).toBeLessThan(1500);
  });
});

describe("a box beside a card that does not go out", () => {
  const leftOut = (hidden: ReturnType<typeof card>, shape: AnnotationSources["shapes"][number]) => layer({ dropped: [hidden], shapes: [shape] }).leftOut;

  it.each(["a\rb", "a\r\nb", "a\nb", "a\u0085b", "a\u2028b", "a\u2029b"])("counts every line of %j", (words) => {
    // Out of reach of one line and its margin, within reach of two.
    expect(leftOut(card("note", 0, 80), text(words))).toBe(1);
    expect(leftOut(card("note", 0, 80), text("ab"))).toBe(0);
  });

  it("leaves a margin above and beside a text", () => {
    expect(leftOut(card("note", 0, -120, 100, 100), text("x"))).toBe(1);
    expect(leftOut(card("note", -110, 0), text("x"))).toBe(1);
  });

  it("gives a line its thickness", () => {
    expect(leftOut(card("note", 0, 6), line("thick"))).toBe(1);
    expect(leftOut(card("note", 0, 6), line("thin"))).toBe(0);
  });

  it("is never inside out", () => {
    const inverted = { kind: "rect", color: "ink" as const, strokeWidth: "thin" as const, geometry: { x: 300, y: 100, w: -200, h: -100 } };
    expect(leftOut(card("note", 150, 20, 20, 20), inverted)).toBe(1);
  });
});
