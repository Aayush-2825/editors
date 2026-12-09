export type RealtimeLocation = Pick<Location, "hostname" | "origin" | "protocol">;

const DEFAULT_REALTIME_PORT = "4001";

const resolveConfiguredPort = (configuredUrl?: string): string => {
  if (!configuredUrl) return DEFAULT_REALTIME_PORT;
  try {
    const parsed = new URL(configuredUrl);
    return parsed.port || (parsed.protocol === "https:" ? "443" : "80");
  } catch {
    return DEFAULT_REALTIME_PORT;
  }
};

/**
 * Resolve the Socket.IO origin.
 *
 * Session cookies are host-only, so the socket must connect to the *same
 * hostname* as the page in both local development and production. In local
 * development the realtime service runs on its own port (`4001` by default,
 * configurable through `NEXT_PUBLIC_REALTIME_URL`), while in production it is
 * reverse-proxied on the same origin under `/socket.io`.
 */
export const getRealtimeSocketOrigin = (
  location?: RealtimeLocation,
  configuredUrl?: string,
): string => {
  const currentLocation =
    location ??
    (typeof window === "undefined" ? undefined : window.location);
  if (!currentLocation) return `http://localhost:${DEFAULT_REALTIME_PORT}`;

  if (
    currentLocation.hostname === "localhost" ||
    currentLocation.hostname.endsWith(".localhost")
  ) {
    const port = resolveConfiguredPort(
      configuredUrl ?? process.env.NEXT_PUBLIC_REALTIME_URL,
    );
    return `${currentLocation.protocol}//${currentLocation.hostname}:${port}`;
  }
  return currentLocation.origin;
};
