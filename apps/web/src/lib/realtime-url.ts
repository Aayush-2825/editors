export type RealtimeLocation = Pick<Location, "hostname" | "origin" | "protocol">;

const DEFAULT_REALTIME_PORT = "4001";

const isLocalNetworkHostname = (hostname: string): boolean => {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized === "::1" ||
    normalized.endsWith(".local")
  ) {
    return true;
  }
  const octets = normalized.split(".").map(Number);
  if (
    octets.length === 4 &&
    octets.every((value) => Number.isInteger(value) && value >= 0 && value <= 255)
  ) {
    return (
      octets[0] === 10 ||
      octets[0] === 127 ||
      (octets[0] === 172 && octets[1]! >= 16 && octets[1]! <= 31) ||
      (octets[0] === 192 && octets[1] === 168)
    );
  }
  return false;
};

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
 * hostname* as the page in both local development and production. During
 * development the realtime service runs on its own port (`4001` by default,
 * configurable through `NEXT_PUBLIC_REALTIME_URL`) for localhost, loopback,
 * and LAN hosts. In production it is reverse-proxied on the same origin under
 * `/socket.io`.
 */
export const getRealtimeSocketOrigin = (
  location?: RealtimeLocation,
  configuredUrl?: string,
): string => {
  const currentLocation =
    location ??
    (typeof window === "undefined" ? undefined : window.location);
  if (!currentLocation) return `http://localhost:${DEFAULT_REALTIME_PORT}`;

  if (isLocalNetworkHostname(currentLocation.hostname)) {
    const port = resolveConfiguredPort(
      configuredUrl ?? process.env.NEXT_PUBLIC_REALTIME_URL,
    );
    return `${currentLocation.protocol}//${currentLocation.hostname}:${port}`;
  }
  return currentLocation.origin;
};
