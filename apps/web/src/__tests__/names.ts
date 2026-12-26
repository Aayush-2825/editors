import { screen } from "@testing-library/react";

const ROLES = ["button", "link", "textbox", "searchbox", "combobox", "checkbox", "switch", "slider", "radio", "spinbutton", "tab", "menuitem", "dialog"];

/** The controls on the page that a screen reader would call only by their role. */
export const unnamed = () =>
  ROLES.flatMap((role) => screen.queryAllByRole(role, { name: (name) => name.trim() === "" }).map((node) => `${role}: ${node.outerHTML.slice(0, 160)}`));
