import { describe, expect, it } from "vitest";
import { externalNotes } from "@/components/review/notes";
import { toPlayerVersion } from "@/lib/external-review";
import type { ClientCommentRow, ClientVersionRow } from "@/lib/api-client";

const version = (actions: string[]): ClientVersionRow => ({
  id: "v1",
  deliverableId: "d1",
  versionNumber: 1,
  processingStatus: "processing",
  reviewStatus: "in_preparation",
  durationFrames: 48,
  fpsNum: 24,
  fpsDen: 1,
  width: 1920,
  height: 1080,
  createdAt: "2026-12-01T00:00:00Z",
  posterUrl: null,
  openRequest: null,
  _perm: { actions },
});

const comment: ClientCommentRow = {
  id: "c1",
  versionId: "v1",
  parentId: null,
  frame: 24,
  plainText: "Tighten the intro",
  annotations: [],
  author: { kind: "guest", name: "Gale", role: null },
  createdAt: "2026-12-01T00:00:00Z",
  resolvedAt: null,
  _perm: { actions: ["view"] },
};

describe("player adapter", () => {
  it("passes the exact rate and the stored frame through", () => {
    const ntsc = { ...version([]), fpsNum: 24000, fpsDen: 1001, durationFrames: 2000 };
    expect(toPlayerVersion(ntsc)).toMatchObject({ fpsNum: 24000, fpsDen: 1001, durationFrames: 2000 });
    expect(externalNotes([{ ...comment, frame: 1800 }])[0]).toMatchObject({
      frame: 1800,
      body: "Tighten the intro",
      author: "Gale",
      audience: "client",
    });
  });

  it("keeps a general note without a frame", () => {
    expect(externalNotes([{ ...comment, frame: null }])[0]!.frame).toBeNull();
  });
});
