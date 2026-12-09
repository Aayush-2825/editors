import { describe, expect, it } from "vitest";
import { getRealtimeSocketOrigin } from "./realtime-url";

describe("getRealtimeSocketOrigin", () => {
  it("uses the current tenant hostname in local development", () => {
    expect(
      getRealtimeSocketOrigin({
        hostname: "agency.localhost",
        origin: "http://agency.localhost:3000",
        protocol: "http:",
      }),
    ).toBe("http://agency.localhost:4001");
  });

  it("honours the configured realtime port in local development", () => {
    expect(
      getRealtimeSocketOrigin(
        {
          hostname: "agency.localhost",
          origin: "http://agency.localhost:3000",
          protocol: "http:",
        },
        "http://localhost:4002",
      ),
    ).toBe("http://agency.localhost:4002");
  });

  it("uses the configured realtime port for loopback and LAN development hosts", () => {
    expect(
      getRealtimeSocketOrigin(
        {
          hostname: "127.0.0.1",
          origin: "http://127.0.0.1:3000",
          protocol: "http:",
        },
        "http://localhost:4002",
      ),
    ).toBe("http://127.0.0.1:4002");
    expect(
      getRealtimeSocketOrigin(
        {
          hostname: "192.168.1.20",
          origin: "http://192.168.1.20:3000",
          protocol: "http:",
        },
        "http://localhost:4001",
      ),
    ).toBe("http://192.168.1.20:4001");
  });

  it("uses the app origin behind production same-origin proxying", () => {
    expect(
      getRealtimeSocketOrigin({
        hostname: "agency.codecstudio.com",
        origin: "https://agency.codecstudio.com",
        protocol: "https:",
      }),
    ).toBe("https://agency.codecstudio.com");
  });
});
