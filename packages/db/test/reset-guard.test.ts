import { describe, expect, it } from "vitest";
import { assertResettable, ResetRefusedError } from "../src/maintenance.js";

const local = "postgresql://postgres:pw@localhost:5432/agency_workspace";

describe("assertResettable", () => {
  it("allows a confirmed local development reset", () => {
    expect(() =>
      assertResettable({ databaseUrl: local, nodeEnv: "development", confirmed: true }),
    ).not.toThrow();
  });

  it("allows the docker compose service host and IPv6 loopback", () => {
    for (const url of [
      "postgresql://postgres:pw@postgres:5432/db",
      "postgresql://postgres:pw@127.0.0.1:5432/db",
      "postgresql://postgres:pw@[::1]:5432/db",
    ]) {
      expect(() =>
        assertResettable({ databaseUrl: url, nodeEnv: undefined, confirmed: true }),
      ).not.toThrow();
    }
  });

  it("refuses without --yes", () => {
    expect(() =>
      assertResettable({ databaseUrl: local, nodeEnv: "development", confirmed: false }),
    ).toThrow(ResetRefusedError);
  });

  it("refuses in production even for a local host", () => {
    expect(() =>
      assertResettable({ databaseUrl: local, nodeEnv: "production", confirmed: true }),
    ).toThrow(/production/);
  });

  it("refuses remote hosts", () => {
    expect(() =>
      assertResettable({
        databaseUrl: "postgresql://app:pw@db.example.com:5432/prod",
        nodeEnv: "development",
        confirmed: true,
      }),
    ).toThrow(/db\.example\.com/);
  });

  it("refuses an invalid URL", () => {
    expect(() =>
      assertResettable({ databaseUrl: "not a url", nodeEnv: "development", confirmed: true }),
    ).toThrow(ResetRefusedError);
  });
});
