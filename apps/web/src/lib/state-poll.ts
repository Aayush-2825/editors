/**
 * How soon an open page learns that its workspace was locked or opened again. No event
 * reaches the browser for it, so every shell asks. Portal and guest pages import this,
 * so it must stay free of anything of the studio's.
 */
export const STATE_POLL_MS = 10_000;
