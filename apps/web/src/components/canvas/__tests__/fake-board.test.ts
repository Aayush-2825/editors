import { expect, it } from "vitest";
import { fakeBoard } from "../spike/fake-board";
import { CANVAS_KINDS } from "../types";

it("makes the board that was asked for, the same every time", () => {
  const size = { items: 300, posters: 120, edges: 400 };
  const { items, edges } = fakeBoard(size, (index) => `blob:${index}`);
  expect(items).toHaveLength(300);
  expect(edges).toHaveLength(400);
  expect(items.filter((item) => item.view?.posterUrl)).toHaveLength(120);
  expect(new Set(items.map((item) => item.view?.posterUrl).filter(Boolean)).size).toBe(120);
  expect(new Set(items.map((item) => item.kind))).toEqual(new Set(CANVAS_KINDS));
  const ids = new Set(items.map((item) => item.id));
  expect(ids.size).toBe(300);
  expect(edges.every(({ from, to }) => from !== to && ids.has(from) && ids.has(to))).toBe(true);
  expect(new Set(edges.map(({ from, to }) => `${from} ${to}`)).size).toBe(400);
  expect(fakeBoard(size, (index) => `blob:${index}`)).toEqual({ items, edges });
});
