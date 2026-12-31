/** Choosing from the app's own list (`InlineSelect`), by keyboard. */
import { fireEvent, screen } from "@testing-library/react";

export function openList(control: HTMLElement) {
  fireEvent.keyDown(control, { key: "Enter" });
  return screen.getByRole("listbox");
}

/** The words of every row, after which the list is closed again. */
export function rowsOf(control: HTMLElement): string[] {
  const list = openList(control);
  const rows = [...list.querySelectorAll('[role="option"]')].map((row) => row.textContent ?? "");
  fireEvent.keyDown(list, { key: "Escape" });
  return rows;
}

export function choose(control: HTMLElement, name: string | RegExp) {
  openList(control);
  fireEvent.keyDown(screen.getByRole("option", { name }), { key: "Enter" });
}

/** The value of a control of the app's own list. */
export const valueOf = (control: HTMLElement) => control.getAttribute("data-value");

/** Every row as it stands, with its value, its words and whether it can be chosen. */
export function optionsOf(control: HTMLElement) {
  const list = openList(control);
  const rows = [...list.querySelectorAll<HTMLElement>('[role="option"]')].map((row) => ({
    value: row.dataset.value ?? "",
    text: row.textContent ?? "",
    disabled: row.getAttribute("aria-disabled") === "true",
  }));
  fireEvent.keyDown(list, { key: "Escape" });
  return rows;
}

export function chooseValue(control: HTMLElement, value: string) {
  const row = openList(control).querySelector<HTMLElement>(`[role="option"][data-value="${value}"]`);
  if (!row) throw new Error(`No row has the value "${value}".`);
  fireEvent.keyDown(row, { key: "Enter" });
}
