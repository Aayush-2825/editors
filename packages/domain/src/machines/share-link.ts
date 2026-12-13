import { defineMachine } from "../machine.js";

/** §4.4 */
export const SHARE_LINK_STATUSES = ["active", "revoked", "expired"] as const;
export type ShareLinkStatus = (typeof SHARE_LINK_STATUSES)[number];

export const SHARE_LINK_COMMANDS = ["revoke", "expire"] as const;
export type ShareLinkCommand = (typeof SHARE_LINK_COMMANDS)[number];

export const shareLinkMachine = defineMachine<ShareLinkStatus, ShareLinkCommand>({
  name: "share_link",
  states: SHARE_LINK_STATUSES,
  commands: SHARE_LINK_COMMANDS,
  initial: "active",
  terminal: ["revoked", "expired"],
  transitions: [
    // §5.7: revoking stays possible in a read-only workspace.
    {
      from: "active",
      to: "revoked",
      command: "revoke",
      actors: ["pm", "owner"],
      effects: ["audit"],
      allowedWhenReadOnly: true,
    },
    { from: "active", to: "expired", command: "expire", actors: ["system"] },
  ],
});
