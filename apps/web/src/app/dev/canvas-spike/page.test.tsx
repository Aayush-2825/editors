import { afterEach, describe, expect, it, vi } from "vitest";
import Page from "./page";

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/components/canvas/spike/canvas-spike", () => ({ CanvasSpike: () => null }));

const open = (query: Record<string, string> = {}) => Page({ searchParams: Promise.resolve(query) });

afterEach(() => vi.unstubAllEnvs());

describe("/dev/canvas-spike", () => {
  it("is a 404 in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    await expect(open()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("opens elsewhere with 300 items and 400 arrows, or as many as the address says", async () => {
    expect((await open()).props).toEqual({ items: 300, posters: 120, edges: 400, onlyVisible: true });
    expect((await open({ items: "2000", posters: "400", cull: "off" })).props).toEqual({ items: 2000, posters: 400, edges: 400, onlyVisible: false });
    expect((await open({ items: "9999999", edges: "-4", posters: "x" })).props).toEqual({ items: 2000, posters: 120, edges: 0, onlyVisible: true });
  });
});
