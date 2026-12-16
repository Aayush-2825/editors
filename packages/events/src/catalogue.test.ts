import { describe, expect, it } from "vitest";
import { EVENT_CATALOGUE, EVENT_TYPES, parseEventPayload } from "./catalogue.js";
import { destinationsFor, eventJobId, TRANSCODE_QUEUE } from "./routes.js";

const transcode = {
  workspaceId: "w",
  assetId: "d",
  versionId: "v",
  originalObjectKey: "workspaces/w/uploads/u/original",
  previewPrefix: "workspaces/w/derived/v/",
};

describe("parseEventPayload", () => {
  it("accepts a valid event", () => {
    const parsed = parseEventPayload({
      type: "version.transcode_requested",
      schemaVersion: 1,
      aggregateType: "version",
      payload: transcode,
    });
    expect(parsed).toEqual({ ok: true, type: "version.transcode_requested", payload: transcode });
  });

  it.each([
    ["an unknown type", { type: "nope", schemaVersion: 1, aggregateType: "version", payload: transcode }],
    ["an unknown schema version", { type: "version.transcode_requested", schemaVersion: 2, aggregateType: "version", payload: transcode }],
    ["the wrong aggregate", { type: "version.transcode_requested", schemaVersion: 1, aggregateType: "task", payload: transcode }],
    ["a missing field", { type: "version.transcode_requested", schemaVersion: 1, aggregateType: "version", payload: { ...transcode, versionId: undefined } }],
    ["an extra field", { type: "version.transcode_requested", schemaVersion: 1, aggregateType: "version", payload: { ...transcode, email: "a@b.c" } }],
    ["a non-object payload", { type: "version.transcode_requested", schemaVersion: 1, aggregateType: "version", payload: "x" }],
  ])("refuses %s as poison", (_label, event) => {
    expect(parseEventPayload(event).ok).toBe(false);
  });

  it("keeps personal data out of every payload", () => {
    const keys = EVENT_TYPES.flatMap((type) => Object.keys(EVENT_CATALOGUE[type].payload.shape));
    for (const forbidden of ["email", "name", "token", "passcode", "reason_text"]) {
      expect(keys.filter((key) => key.toLowerCase().includes(forbidden))).toEqual([]);
    }
  });
});

describe("routes", () => {
  it("sends the transcode request to the transcode queue keyed by version", () => {
    const [destination] = destinationsFor("version.transcode_requested");
    expect(destination?.queue).toBe(TRANSCODE_QUEUE);
    expect(destination?.jobId({ id: "42", payload: transcode })).toBe("v");
    expect(destination?.data?.({ id: "42", payload: transcode })).toEqual(transcode);
  });

  it("names event jobs so BullMQ accepts them (never all digits, never a colon)", () => {
    const jobId = eventJobId({ id: "123" });
    expect(jobId).toBe("evt-123");
    expect(/^\d+$/.test(jobId) || jobId.includes(":")).toBe(false);
  });

  it("routes nothing else yet", () => {
    expect(EVENT_TYPES.filter((type) => destinationsFor(type).length > 0)).toEqual(["version.transcode_requested"]);
  });
});
