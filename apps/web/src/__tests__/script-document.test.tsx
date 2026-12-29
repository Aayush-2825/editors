import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ScriptBlock } from "@repo/shared";
import { ScriptBlocks } from "@/components/review/script-document";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const words = (text: string) => [{ type: "text" as const, text, styles: {} }];
const block = (id: string, type: string, content: unknown, props: Record<string, unknown> = {}) =>
  ({ id, type, props, content, children: [] }) as unknown as ScriptBlock;

const table = { type: "tableContent", rows: [{ cells: [{ type: "tableCell", content: words("A") }] }] };

it.each([
  ["a table", block("t", "table", table)],
  ["a checklist item", block("c", "checkListItem", words("Book the studio"), { checked: true })],
])("renders %s without a console error", (_name, given) => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  render(<ScriptBlocks blocks={[given]} renderCard={() => null} />);
  expect(error.mock.calls).toEqual([]);
});
