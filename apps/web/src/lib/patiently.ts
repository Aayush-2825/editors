import { ApiClientError } from "./api-client";

const WAIT_SECONDS = 20;
const TRIES = 30;

/**
 * Asks again when the server says "too many requests", after as long as it says. A
 * folder of footage takes more requests than one minute allows, and that is no failure.
 */
export async function patiently<T>(ask: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    signal?.throwIfAborted();
    try {
      return await ask();
    } catch (error) {
      if (!(error instanceof ApiClientError) || error.status !== 429 || error.code !== "RATE_LIMITED" || attempt === TRIES) throw error;
      const seconds = error.retryAfterSeconds ?? WAIT_SECONDS;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, seconds * 1000);
        signal?.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
      });
    }
  }
}
