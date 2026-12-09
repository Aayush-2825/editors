export type RealtimeLocation = Pick<Location, "hostname" | "origin" | "protocol">;

export const getRealtimeSocketOrigin = (
  location?: RealtimeLocation,
): string => {
  const currentLocation =
    location ??
    (typeof window === "undefined" ? undefined : window.location);
  if (!currentLocation) return "http://localhost:4001";

  if (
    currentLocation.hostname === "localhost" ||
    currentLocation.hostname.endsWith(".localhost")
  ) {
    return `${currentLocation.protocol}//${currentLocation.hostname}:4001`;
  }
  return currentLocation.origin;
};
