import { ApiClientError } from "./api-client";
import { patiently } from "./patiently";

const TRIES_AGAIN = 3;
const TRY_AGAIN_MS = 1000;

/** Ends early, and without an error, when it is cancelled. */
export const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
  });

/** `fetch` rejects with a TypeError when there is no answer. */
const mayPass = (error: unknown) => (error instanceof ApiClientError ? error.status >= 500 : error instanceof TypeError);

/**
 * Asks again after 1, 2 and 4 seconds when the server stumbles or cannot be reached. A
 * refusal (4xx) stands, but for "too many requests", which `patiently` waits out.
 */
export async function steadily<T>(ask: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let again = 0; ; again += 1) {
    try {
      return await patiently(ask, signal);
    } catch (error) {
      // Cancelled meanwhile, `patiently` says so before it asks.
      if (again === TRIES_AGAIN || !mayPass(error)) throw error;
      await pause(TRY_AGAIN_MS * 2 ** again, signal);
    }
  }
}
