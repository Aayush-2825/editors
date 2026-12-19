/**
 * The moments after which nothing already loaded may be shown: a sign-in or
 * sign-out, a request for another workspace, or a 401. The auth and API clients
 * announce them; the session provider clears the query cache.
 */
export type SessionBoundary = "auth" | "workspace" | "unauthorized";

type Listener = (boundary: SessionBoundary) => void;

const listeners = new Set<Listener>();

export function onSessionBoundary(listener: Listener): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Synchronous, so it is done before the caller's own `await` returns. */
export function announceSessionBoundary(boundary: SessionBoundary): void {
  listeners.forEach((listener) => listener(boundary));
}
